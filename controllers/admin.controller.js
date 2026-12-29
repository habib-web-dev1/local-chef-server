const { notify, send, admins } = require("../notifications");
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
      if (req.dbUser.role === "admin" || (requestType === "chef-role" && req.dbUser.role === "chef")) {
        return res.status(409).send({ message: "Your account already has this access." });
      }
      const newRequest = {
        userId: req.user.uid,
        userName: req.user.displayName,
        userEmail: req.user.email,
        requestType, // "chef-role" or "admin-role"
        details,
        status: "pending",
        createdAt: new Date(),
      };
      const result = await db.requests.updateOne(
        { userId: req.user.uid, requestType, status: "pending" },
        { $setOnInsert: newRequest }, { upsert: true }
      );
      if (!result.upsertedCount) return res.status(409).send({ message: "This application is already pending." });
      await notify(db, () => admins(db, "application/" + result.upsertedId, "account",
        "New role application", requestType === "chef-role" ? "Chef access requested" : "Admin access requested",
        "manage-requests?focus=" + result.upsertedId));
      res.status(201).send({ insertedId: result.upsertedId });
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

      const target = { uid: request.userId, email: request.userEmail, status: "active",
        role: request.requestType === "chef-role" ? "user" : { $in: ["chef", "user"] } };
      if (status === "approved" && (!target.uid || !target.email || !await db.users.findOne(target))) {
        return res.status(409).send({ message: "Applicant is inactive or no longer eligible for this role." });
      }
      // Commit the role and its decision together, including for legacy null chef profiles.
      await db.client.withSession(session => session.withTransaction(async () => {
        const decision = await db.requests.updateOne(
          { _id: request._id, status: "pending" },
          { $set: { status, processedAt: new Date() } }, { session }
        );
        if (!decision.matchedCount) throw new Error("Request changed");
        if (status !== "approved") return;
        const applicant = await db.users.findOne(target, { session });
        if (!applicant) throw new Error("Request changed");
        const change = { role: request.requestType === "chef-role" ? "chef" : "admin" };
        if (change.role === "chef") {
          change.chefDetails = { ...applicant.chefDetails, isVerified: true,
            chefId: applicant.chefDetails?.chefId || chefId || "chef-" + request._id };
        }
        const changed = await db.users.updateOne(target, { $set: change }, { session });
        if (!changed.matchedCount) throw new Error("Request changed");
      }));
      await notify(db, () => send(db, request.userId, "application/" + request._id + "/" + status, "account",
        "Application " + status, request.requestType === "chef-role" ? "Chef access" : "Admin access", "profile"));
      res.send({ success: true, message: `Request ${status}` });
    } catch (error) {
      if (error.message === "Request changed") return res.sendStatus(409);
      console.error("Request failed", error.name);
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
        status: { $regex: /^(pending|accepted|processing|out_for_delivery)$/i },
      });

      // Derive both figures from the same payments, independently of delivery status.
      const monthlyRevenue = await ordersCollection.aggregate([
        { $match: { "payment.status": "paid" } },
        { $group: {
          _id: { $dateToString: {
            format: "%Y-%m",
            date: { $convert: {
              input: { $ifNull: ["$paidAt", "$createdAt"] },
              to: "date", onError: null, onNull: null,
            } },
            onNull: "Unknown",
          } },
          cents: { $sum: { $round: [{ $multiply: [
            { $convert: { input: "$totalPrice", to: "double", onError: 0, onNull: 0 } },
            100,
          ] }, 0] } },
        } },
        { $sort: { _id: 1 } },
        { $project: { month: "$_id", revenue: { $divide: ["$cents", 100] }, _id: 0 } },
      ]).toArray();
      const totalRevenue = monthlyRevenue.reduce(
        (sum, row) => sum + Math.round(row.revenue * 100), 0
      ) / 100;

      const orderStatusData = await ordersCollection
        .aggregate([
          { $group: { _id: "$status", value: { $sum: 1 } } },
          { $project: { name: "$_id", value: 1, _id: 0 } },
        ])
        .toArray();

      const failedRefunds = await ordersCollection.find(
        { "payment.status": "refund_failed" }, { projection: { _id: 1, totalPrice: 1 } }
      ).toArray();
      res.send({
        failedRefunds,
        users: usersCount,
        meals: mealsCount,
        revenue: totalRevenue,
        delivered: deliveredCount,
        pending: pendingCount,
        monthlyRevenue,
        orderStatusData,
      });
    } catch (error) {
      console.error("Stats Error:", error.name);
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
          { $sort: { createdAt: -1, _id: -1 } },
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
