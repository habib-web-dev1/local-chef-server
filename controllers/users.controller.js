// local-chef-server/controllers/users.controller.js

module.exports = (getDb) => {
  // Helper function to get DB access
  const getCollections = getDb;
  const getUserByEmail = async (req, res) => {
    const db = getCollections();
    try {
      const email = req.params.email;
      const user = await db.users.findOne({ email: email });

      if (!user) {
        return res.status(404).send({ message: "User not found" });
      }

      res.send(user);
    } catch (error) {
      console.error("Error in getUserByEmail:", error);
      res.status(500).send({ message: "Server error fetching user" });
    }
  };

  // --- 🔒 ROLE VERIFICATION MIDDLEWARE (High-Order Function) ---
  const checkRole = (requiredRole) => async (req, res, next) => {
    const db = getCollections();

    // 1. Ensure verifyToken ran first
    if (!req.user) {
      return res
        .status(401)
        .send({ message: "Unauthorized: No token provided" });
    }

    try {
      // 2. Look up user by email (most reliable)
      const user = await db.users.findOne({ email: req.user.email });

      if (!user) {
        return res
          .status(403)
          .send({ message: "Forbidden: User record not found" });
      }

      // 3. Check for suspension
      if (user.status === "fraud") {
        return res
          .status(403)
          .send({ message: "Forbidden: Account suspended" });
      }

      // 4. Role Authorization
      const isAdmin = user.role === "admin";
      const isChef = user.role === "chef";

      if (requiredRole === "admin" && !isAdmin) {
        return res
          .status(403)
          .send({ message: "Forbidden: Admin access only" });
      }

      if (requiredRole === "chef" && !isChef && !isAdmin) {
        // Allow admins to access chef routes, but reject standard users
        return res.status(403).send({ message: "Forbidden: Chef access only" });
      }

      req.dbUser = user; // Pass the full DB user to the next function
      next();
    } catch (error) {
      res
        .status(500)
        .send({ message: "Server error during role verification" });
    }
  };

  // --- 👥 USER CRUD OPERATIONS ---

  // POST /api/users - Register or Login user
  const saveUser = async (req, res) => {
    const { users } = getDb();
    const user = req.body;

    try {
      const query = { email: user.email };

      // Explicitly define the fields to ensure they aren't null
      const newUser = {
        $set: {
          uid: user.uid,
          email: user.email,
          displayName: user.displayName,
          photoURL: user.photoURL,
          address: user.address,
          updatedAt: new Date(),
        },
        $setOnInsert: {
          createdAt: new Date(),
          role: "user", // ✅ Only set on the very first registration
          status: "active", // ✅ Only set on the very first registration
        },
      };
      const result = await users.updateOne(query, newUser, { upsert: true });

      // const result = await db.users.insertOne(newUser);
      res.send(result);
    } catch (error) {
      res.status(500).send({ message: "Failed to save user" });
    }
  };

  // GET /api/users/profile - Get current user profile
  const getProfile = async (req, res) => {
    const db = getCollections();
    try {
      const user = await db.users.findOne(
        { uid: req.user.uid },
        { projection: { createdAt: 0, updatedAt: 0 } }
      );
      if (!user) return res.status(404).send({ message: "User not found" });
      res.send(user);
    } catch (error) {
      res.status(500).send({ message: "Server error" });
    }
  };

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
  const verifyAdmin = async (req, res, next) => {
    const db = getCollections(); // Use the helper to get DB access
    const email = req.user?.email;

    try {
      const user = await db.users.findOne({ email: email });
      if (!user || user.role !== "admin") {
        return res
          .status(403)
          .send({ message: "Forbidden: Admin access only" });
      }
      req.dbUser = user;
      next();
    } catch (error) {
      res.status(500).send({ message: "Admin verification failed" });
    }
  };

  const verifyChef = async (req, res, next) => {
    try {
      const db = getCollections(); // Use your helper function
      const email = req.user?.email; // Decoded from JWT by verifyToken

      const user = await db.users.findOne({ email: email });

      if (!user || user.role !== "chef") {
        return res
          .status(403)
          .send({ message: "Forbidden: Only chefs can perform this action." });
      }

      if (user.status === "fraud") {
        return res.status(403).send({ message: "Account suspended." });
      }

      req.dbUser = user; // Attach DB data for the next function
      next();
    } catch (error) {
      res.status(500).send({ message: "Chef verification failed." });
    }
  };
  // GET /users/top-chefs - Public: Fetch top 4 active chefs
  const getTopChefs = async (req, res) => {
    const db = getCollections();
    try {
      const result = await db.users
        .find({ role: "chef", status: "active" })
        .sort({ rating: -1 }) // Sort by highest rating
        .limit(4) // Only get 4 for the homepage
        .toArray();

      res.send(result);
    } catch (error) {
      console.error("Error fetching top chefs:", error);
      res.status(500).send({ message: "Failed to fetch top chefs" });
    }
  };
  // --- 🎯 THE RETURN OBJECT ---
  // All keys here must match your destructuring in users.route.js
  return {
    saveUser,
    getProfile,
    updateProfile,
    getAllUsers,
    updateUserRole,
    verifyAdmin,
    verifyChef,
    getUserByEmail,
    getTopChefs,
  };
};
