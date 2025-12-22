module.exports = (getDb) => {
  const { ObjectId } = require("mongodb");

  const getAllUsers = async (req, res) => {
    const db = getDb();
    try {
      const users = await db.users.find({}).sort({ createdAt: -1 }).toArray();
      res.send(users);
    } catch (error) {
      res.status(500).send({ message: "Failed to fetch users" });
    }
  };

  const updateUserRole = async (req, res) => {
    const db = getDb();
    const { role } = req.body;
    if (!["user", "chef", "admin"].includes(role)) {
      return res.status(400).send({ message: "Invalid role" });
    }
    try {
      const result = await db.users.updateOne(
        { uid: req.params.uid },
        { $set: { role, updatedAt: new Date() } }
      );
      res.send(result);
    } catch (error) {
      res.status(500).send({ message: "Update failed" });
    }
  };

  const updateUserStatus = async (req, res) => {
    const db = getDb();
    const { status } = req.body;
    try {
      const result = await db.users.updateOne(
        { uid: req.params.uid },
        { $set: { status, updatedAt: new Date() } }
      );
      res.send(result);
    } catch (error) {
      res.status(500).send({ message: "Status update failed" });
    }
  };

  const submitRoleRequest = async (req, res) => {
    const db = getDb();
    const { requestType, details } = req.body;
    try {
      const newRequest = {
        userId: req.user.uid,
        userName: req.user.displayName,
        userEmail: req.user.email,
        requestType,
        details,
        status: "pending",
        createdAt: new Date(),
      };
      const result = await db.requests.insertOne(newRequest);
      res.status(201).send(result);
    } catch (error) {
      res.status(500).send({ message: "Request submission failed" });
    }
  };

  const getPendingRequests = async (req, res) => {
    const db = getDb();
    try {
      const result = await db.requests
        .find({})
        .sort({ createdAt: -1 })
        .toArray();
      res.send(result);
    } catch (error) {
      res.status(500).send({ message: "Failed to fetch requests" });
    }
  };

  const processRoleRequest = async (req, res) => {
    const db = getDb();
    const { status, chefId } = req.body;
    const requestId = req.params.id;

    try {
      //  Get the request details
      const request = await db.requests.findOne({
        _id: new ObjectId(requestId),
      });
      if (!request)
        return res.status(404).send({ message: "Request not found" });

      //  Update the request status
      await db.requests.updateOne(
        { _id: new ObjectId(requestId) },
        { $set: { status, processedAt: new Date() } }
      );

      if (status === "approved") {
        const roleToAssign =
          request.requestType === "chef-role" ? "chef" : "admin";
        const userUpdate = { $set: { role: roleToAssign } };

        if (roleToAssign === "chef") {
          userUpdate.$set["chefDetails.chefId"] =
            chefId || `chef-${Date.now()}`;
          userUpdate.$set["chefDetails.isVerified"] = true;
        }

        await db.users.updateOne({ email: request.userEmail }, userUpdate);
      }

      res.send({ success: true, message: `Request ${status}` });
    } catch (error) {
      console.error(error);
      res.status(500).send({ message: "Processing failed" });
    }
  };

  const getPlatformStats = async (req, res) => {
    const db = getDb();
    try {
      const ordersCollection = db.orders;
      const usersCollection = db.users;
      const mealsCollection = db.meals;

      const usersCount = await usersCollection.countDocuments();
      const mealsCount = await mealsCollection.countDocuments();

      const deliveredCount = await ordersCollection.countDocuments({
        status: { $regex: /^delivered$/i },
      });
      const pendingCount = await ordersCollection.countDocuments({
        status: { $regex: /^(pending|accepted|processing)$/i },
      });

      const revenueData = await ordersCollection
        .aggregate([
          {
            $match: {
              $or: [
                { status: { $regex: /^(paid|delivered|confirmed)$/i } },
                { "payment.status": "paid" },
              ],
            },
          },
          {
            $group: {
              _id: null,
              total: {
                $sum: {
                  $convert: { input: "$totalPrice", to: "double", onError: 0 },
                },
              },
            },
          },
        ])
        .toArray();

      const totalRevenue = revenueData.length > 0 ? revenueData[0].total : 0;

      const monthlyRevenue = await ordersCollection
        .aggregate([
          { $match: { status: { $regex: /^(paid|delivered|confirmed)$/i } } },
          {
            $group: {
              _id: { $dateToString: { format: "%Y-%m", date: "$createdAt" } },
              revenue: {
                $sum: {
                  $convert: { input: "$totalPrice", to: "double", onError: 0 },
                },
              },
            },
          },
          { $sort: { _id: 1 } },
          {
            $project: {
              month: "$_id",
              revenue: 1,
              _id: 0,
            },
          },
        ])
        .toArray();

      const orderStatusData = await ordersCollection
        .aggregate([
          { $group: { _id: "$status", value: { $sum: 1 } } },
          { $project: { name: "$_id", value: 1, _id: 0 } },
        ])
        .toArray();

      res.send({
        users: usersCount,
        meals: mealsCount,
        revenue: totalRevenue,
        delivered: deliveredCount,
        pending: pendingCount,
        monthlyRevenue,
        orderStatusData,
      });
    } catch (error) {
      console.error("Stats Error:", error);
      res.status(500).send({ message: "Internal Server Error" });
    }
  };

  const getAllRequests = async (req, res) => {
    const db = getDb();
    try {
      const result = await db.requests
        .aggregate([
          {
            $lookup: {
              from: "users",
              localField: "userEmail",
              foreignField: "email",
              as: "userDetails",
            },
          },
          {
            $addFields: {
              userName: {
                $ifNull: [
                  { $arrayElemAt: ["$userDetails.displayName", 0] },
                  "$userName",
                ],
              },
              userPhoto: { $arrayElemAt: ["$userDetails.photoURL", 0] },
            },
          },
          { $project: { userDetails: 0 } },
        ])
        .toArray();

      res.send(result);
    } catch (error) {
      res.status(500).send({ message: "Failed to fetch requests" });
    }
  };

  return {
    getAllUsers,
    updateUserRole,
    updateUserStatus,
    submitRoleRequest,
    getPendingRequests,
    processRoleRequest,
    getPlatformStats,
    getAllRequests,
  };
};
