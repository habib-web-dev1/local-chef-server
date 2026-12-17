// local-chef-server/controllers/admin.controller.js

module.exports = (getDb) => {
  const { ObjectId } = require("mongodb");

  // GET /api/admin/users
  const getAllUsers = async (req, res) => {
    const db = getDb();
    try {
      const users = await db.users.find({}).sort({ createdAt: -1 }).toArray();
      res.send(users);
    } catch (error) {
      res.status(500).send({ message: "Failed to fetch users" });
    }
  };

  // PATCH /api/admin/user/:uid/role
  const updateUserRole = async (req, res) => {
    const db = getDb();
    const { role } = req.body;
    if (req.params.uid === req.user.uid) return res.sendStatus(403);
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

  // PATCH /api/admin/user/:uid/status
  const updateUserStatus = async (req, res) => {
    const db = getDb();
    const { status } = req.body;
    if (req.params.uid === req.user.uid) return res.sendStatus(403);
    if (!["fraud", "active"].includes(status)) return res.sendStatus(400);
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

  // POST /api/admin/request (For users to apply)
  const submitRoleRequest = async (req, res) => {
    const db = getDb();
    const { requestType, details } = req.body;
    if (!["chef-role", "admin-role"].includes(requestType)) return res.sendStatus(400);
    try {
      const newRequest = {
        userId: req.user.uid,
        userName: req.user.displayName,
        userEmail: req.user.email,
        requestType, // "chef-role" or "admin-role"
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

  // GET /api/admin/requests (For ManageRequests.jsx)
  const getPendingRequests = async (req, res) => {
    const db = getDb();
    try {
      // Find all requests, or filter by { status: "pending" }
      const result = await db.requests
        .find({})
        .sort({ createdAt: -1 })
        .toArray();
      res.send(result);
    } catch (error) {
      res.status(500).send({ message: "Failed to fetch requests" });
    }
  };

  // PATCH /api/admin/request/:id/process
  const processRoleRequest = async (req, res) => {
    const db = getDb();
    const { status, chefId } = req.body; // status: 'approved' or 'rejected'
    const requestId = req.params.id;

    try {
      // 1. Get the request details
      const request = await db.requests.findOne({
        _id: new ObjectId(requestId),
      });
      if (!request)
        return res.status(404).send({ message: "Request not found" });

      if (!["approved", "rejected"].includes(status) ||
          !["chef-role", "admin-role"].includes(request.requestType) ||
          request.status !== "pending" || request.userId === req.user.uid) {
        return res.sendStatus(400);
      }

      // 2. Update the request status
      await db.requests.updateOne(
        { _id: new ObjectId(requestId) },
        { $set: { status, processedAt: new Date() } }
      );

      // 3. If approved, update the user's actual role
      if (status === "approved") {
        const roleToAssign =
          request.requestType === "chef-role" ? "chef" : "admin";
        const userUpdate = { $set: { role: roleToAssign } };

        if (roleToAssign === "chef") {
          userUpdate.$set["chefDetails.chefId"] =
            chefId || `chef-${Date.now()}`;
          userUpdate.$set["chefDetails.isVerified"] = true;
        }

        await db.users.updateOne({ uid: request.userId, email: request.userEmail }, userUpdate);
      }

      res.send({ success: true, message: `Request ${status}` });
    } catch (error) {
      console.error(error);
      res.status(500).send({ message: "Processing failed" });
    }
  };

  // GET /api/admin/stats (Already complete in your snippet)
  const getPlatformStats = async (req, res) => {
    const db = getDb();
    try {
      const ordersCollection = db.orders;
      const usersCollection = db.users;
      const mealsCollection = db.meals;

      const usersCount = await usersCollection.countDocuments();
      const mealsCount = await mealsCollection.countDocuments();

      // 🎯 FIX: Support both lowercase and Capitalized statuses
      const deliveredCount = await ordersCollection.countDocuments({
        status: { $regex: /^delivered$/i },
      });
      const pendingCount = await ordersCollection.countDocuments({
        status: { $regex: /^(pending|accepted|processing)$/i },
      });

      // 🎯 FIX: Ensure totalPrice is treated as a number
      const revenueData = await ordersCollection
        .aggregate([
          {
            $match: {
              // Match if the order is paid OR delivered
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

      // 🎯 FIX: Monthly Revenue with proper sorting and mapping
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
              // 🎯 FIX: Fallback to the name already stored in the request if lookup fails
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
