const { handler } = require("../storefronts");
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
    const owner = { uid: req.user.uid, email: req.user.email };
    const { specialty } = req.body;
    if (req.dbUser?.role === "chef" && specialty !== undefined &&
      (typeof specialty !== "string" || specialty.length > 100)) {
      return res.status(400).send({ message: "Use up to 100 characters for your specialty." });
    } // Use email from the verified token

    try {
      const user = await db.users.findOne(owner);
      if (!user) return res.status(404).send({ message: "User not found" });

      // Build the update object
      const updateFields = {
        ...(displayName !== undefined && { displayName }),
        ...(photoURL !== undefined && { photoURL }),
        ...(address !== undefined && { address }),
        updatedAt: new Date(),
      };

      // Allow bio updates only for Chefs or Admins
      if (
        (user.role === "chef" || user.role === "admin") &&
        bio !== undefined
      ) {
        if (typeof bio !== "string") return res.sendStatus(400);
        if (user.chefDetails === null) updateFields.chefDetails = { bio };
        else updateFields["chefDetails.bio"] = bio;
      }
      if (user.role === "chef" && specialty !== undefined) {
        updateFields.specialty = specialty.trim();
      }

      const result = await db.users.findOneAndUpdate(
        owner,
        { $set: updateFields },
        { returnDocument: "after" }
      );

      const updatedUser = result.value || result;
      res.send({ message: "Profile updated", user: updatedUser });
    } catch (error) {
      console.error("Update Error:", error.name);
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
      if (!result.matchedCount) return res.sendStatus(404);
      res.send(result);
    } catch (error) {
      res.status(500).send({ message: "Failed to update user" });
    }
  };
  // GET /users/top-chefs - Public: Fetch top 4 active chefs
  const getTopChefs = handler(getDb, true);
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
