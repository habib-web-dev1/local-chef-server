const express = require("express");

module.exports = ({ verifyToken, getDb }) => {
  const router = express.Router();

  const {
    saveUser,
    getProfile,
    getUserByEmail,
    updateProfile,
    getAllUsers,
    updateUserRole,
    verifyAdmin,
    getTopChefs,
  } = require("../controllers/users.controller")(getDb);
  router.get("/top-chefs", getTopChefs);

  router.get("/:email", verifyToken, getUserByEmail);
  router.post("/", saveUser);
  router.get("/profile", verifyToken, getProfile);
  router.patch("/profile", verifyToken, updateProfile);

  router.get("/all", verifyToken, verifyAdmin, getAllUsers);

  router.patch("/update-role/:uid", verifyToken, verifyAdmin, updateUserRole);

  return router;
};
