const { withRatings } = require("../meal-ratings");
// local-chef-server/controllers/users.controller.js

module.exports = (getDb) => {
  // Helper function to get DB access
  const getCollections = getDb;
  const { requireRole } = require("../auth");
  const verifyChef = requireRole("chef");
  const verifyAdmin = requireRole("admin");
  const getProfile = (req, res) => res.send(req.dbUser);

  // PATCH /api/users/profile - Update user profile details
  const updateProfile = async (req, res) => {
    const db = getCollections();
    // 🎯 Added 'address' here so it actually saves to DB
    const { displayName, photoURL, bio, address } = req.body;
    const userEmail = req.user.email; // Use email from the verified token

    try {
      // 🎯 Find by email instead of UID
      const user = await db.users.findOne({ email: userEmail });
      if (!user) return res.status(404).send({ message: "User not found" });

      // Build the update object
      const updateFields = {
        displayName,
        photoURL,
        address, // 🎯 Ensure address is saved
        updatedAt: new Date(),
      };

      // Allow bio updates only for Chefs or Admins
      if (
        (user.role === "chef" || user.role === "admin") &&
        bio !== undefined
      ) {
        updateFields["chefDetails.bio"] = bio;
      }

      const result = await db.users.findOneAndUpdate(
        { email: userEmail }, // 🎯 Match by email
        { $set: updateFields },
        { returnDocument: "after" }
      );

      const updatedUser = result.value || result;
      res.send({ message: "Profile updated", user: updatedUser });
    } catch (error) {
      console.error("Update Error:", error);
      res.status(500).send({ message: "Update failed" });
    }
  };
  // GET /api/users/all - Admin only: Fetch all users
  const getAllUsers = async (req, res) => {
    const db = getCollections();
    try {
      const result = await db.users.find().toArray();
      res.send(result);
    } catch (error) {
      res.status(500).send({ message: "Failed to fetch users" });
    }
  };

  // PATCH /api/users/update-role/:uid - Admin only: Change role/status
  const updateUserRole = async (req, res) => {
    const db = getCollections();
    const { role, status } = req.body;
    const targetUid = req.params.uid;
    if ((role !== undefined && !["user", "chef", "admin"].includes(role)) ||
        (status !== undefined && !["active", "fraud"].includes(status))) {
      return res.status(400).send({ message: "Invalid role or status" });
    }

    // 🛡️ Safety: Prevent Admin from demoting themselves or suspending themselves
    if (req.user.uid === targetUid && (role || status)) {
      return res
        .status(403)
        .send({ message: "Admins cannot change their own role or status." });
    }

    try {
      const result = await db.users.updateOne(
        { uid: targetUid },
        {
          $set: {
            ...(role && { role }),
            ...(status && { status }),
            updatedAt: new Date(),
          },
        }
      );
      res.send(result);
    } catch (error) {
      res.status(500).send({ message: "Failed to update user" });
    }
  };
  // GET /users/top-chefs - Public: Fetch top 4 active chefs
  const getTopChefs = async (req, res) => {
    const db = getCollections();
    try {
      const result = await db.users
        .aggregate([
          { $match: { role: "chef", status: "active" } },
          { $lookup: {
            from: "meals", let: { chefId: "$uid" }, as: "menu",
            pipeline: [
              { $match: { status: "available", stock: { $ne: 0 }, $expr: { $eq: ["$chef.uid", "$$chefId"] } } },
              ...withRatings,
              { $project: { points: { $multiply: ["$rating", "$reviewsCount"] }, reviewsCount: 1 } },
            ],
          } },
          { $project: {
            displayName: 1, photoURL: 1, specialty: 1, totalMeals: { $size: "$menu" },
            reviewsCount: { $sum: "$menu.reviewsCount" }, points: { $sum: "$menu.points" },
          } },
          { $match: { totalMeals: { $gt: 0 } } },
          { $set: { rating: { $cond: [
            { $gt: ["$reviewsCount", 0] },
            { $round: [{ $divide: ["$points", "$reviewsCount"] }, 1] }, 0,
          ] } } },
          { $sort: { rating: -1, reviewsCount: -1, _id: 1 } },
          { $limit: 4 },
          { $unset: "points" },
        ]).toArray();

      res.send(result);
    } catch (error) {
      console.error("Error fetching top chefs:", error);
      res.status(500).send({ message: "Failed to fetch top chefs" });
    }
  };
  // --- 🎯 THE RETURN OBJECT ---
  // All keys here must match your destructuring in users.route.js
  return {
    getProfile,
    updateProfile,
    getAllUsers,
    updateUserRole,
    verifyAdmin,
    verifyChef,
    getTopChefs,
  };
};
