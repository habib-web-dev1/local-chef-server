module.exports = (getDb) => {
  const getCollections = getDb;
  const getUserByEmail = async (req, res) => {
    const db = getCollections();
    try {
      const email = req.params.email;
      const user = await db.users.findOne({ email: email });

      if (!user) {
        return res.status(200).send(null);
      }

      res.send(user);
    } catch (error) {
      console.error("Error in getUserByEmail:", error);
      res.status(500).send({ message: "Server error fetching user" });
    }
  };
  const checkRole = (requiredRole) => async (req, res, next) => {
    const db = getCollections();

    if (!req.user) {
      return res
        .status(401)
        .send({ message: "Unauthorized: No token provided" });
    }
    try {
      const user = await db.users.findOne({ email: req.user.email });

      if (!user) {
        return res
          .status(403)
          .send({ message: "Forbidden: User record not found" });
      }
      if (user.status === "fraud") {
        return res
          .status(403)
          .send({ message: "Forbidden: Account suspended" });
      }
      const isAdmin = user.role === "admin";
      const isChef = user.role === "chef";

      if (requiredRole === "admin" && !isAdmin) {
        return res
          .status(403)
          .send({ message: "Forbidden: Admin access only" });
      }

      if (requiredRole === "chef" && !isChef && !isAdmin) {
        return res.status(403).send({ message: "Forbidden: Chef access only" });
      }

      req.dbUser = user;
      next();
    } catch (error) {
      res
        .status(500)
        .send({ message: "Server error during role verification" });
    }
  };

  const saveUser = async (req, res) => {
    const { users } = getDb();
    const user = req.body;

    try {
      const query = { email: user.email };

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
          role: "user",
          status: "active",
        },
      };
      const result = await users.updateOne(query, newUser, { upsert: true });

      res.send(result);
    } catch (error) {
      res.status(500).send({ message: "Failed to save user" });
    }
  };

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

  const updateProfile = async (req, res) => {
    const db = getCollections();
    const { displayName, photoURL, bio, address } = req.body;
    const userEmail = req.user.email; // Extracted from verified JWT token

    try {
      const user = await db.users.findOne({ email: userEmail });
      if (!user) return res.status(404).send({ message: "User not found" });

      const updateFields = {
        displayName,
        photoURL,
        address,
        updatedAt: new Date(),
      };

      // Handle bio for Chefs or Admins
      if (
        (user.role === "chef" || user.role === "admin") &&
        bio !== undefined
      ) {
        updateFields["chefDetails.bio"] = bio;
      }

      // --- REPLACE YOUR OLD findOneAndUpdate LOGIC WITH THIS ---
      const result = await db.users.findOneAndUpdate(
        { email: userEmail },
        { $set: updateFields },
        { returnDocument: "after" }
      );

      // Vercel / MongoDB Node Driver 6.x fix
      const updatedUser = result.value ? result.value : result;

      if (!updatedUser) {
        return res
          .status(404)
          .send({ message: "Update failed, user not found" });
      }

      res.send({ message: "Profile updated", user: updatedUser });
      // -------------------------------------------------------
    } catch (error) {
      console.error("Update Error:", error);
      res.status(500).send({ message: "Update failed" });
    }
  };

  const getAllUsers = async (req, res) => {
    const db = getCollections();
    try {
      const result = await db.users.find().toArray();
      res.send(result);
    } catch (error) {
      res.status(500).send({ message: "Failed to fetch users" });
    }
  };

  const updateUserRole = async (req, res) => {
    const db = getCollections();
    const { role, status } = req.body;
    const targetUid = req.params.uid;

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
    const db = getCollections();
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
      const db = getCollections();
      const email = req.user?.email;

      const user = await db.users.findOne({ email: email });

      if (!user || user.role !== "chef") {
        return res
          .status(403)
          .send({ message: "Forbidden: Only chefs can perform this action." });
      }

      if (user.status === "fraud") {
        return res.status(403).send({ message: "Account suspended." });
      }

      req.dbUser = user;
      next();
    } catch (error) {
      res.status(500).send({ message: "Chef verification failed." });
    }
  };

  const getTopChefs = async (req, res) => {
    const db = getCollections();
    try {
      const result = await db.users
        .find({ role: "chef", status: "active" })
        .sort({ rating: -1 })
        .limit(4)
        .toArray();

      res.send(result);
    } catch (error) {
      console.error("Error fetching top chefs:", error);
      res.status(500).send({ message: "Failed to fetch top chefs" });
    }
  };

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
