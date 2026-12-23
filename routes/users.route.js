// local-chef-server/routes/users.route.js (Corrected Import/Destructuring)

const express = require("express");

module.exports = ({ verifyToken, signIn, getDb }) => {
  const router = express.Router();

  // 1. Call the controller setup function, passing getDb.
  // 2. Destructure the returned object to get the handler functions.
  const {
    getProfile,
    updateProfile,
    getAllUsers,
    updateUserRole,
    verifyAdmin,
    getTopChefs,
  } = require("../controllers/users.controller")(getDb);
  const storefront = require("../storefronts").handler(getDb);
  router.get("/chefs", storefront);
  router.get("/chefs/:id", storefront);
  router.get("/top-chefs", getTopChefs);
  // Now use the destructured functions
  router.post("/", signIn, getProfile);
  router.get("/profile", verifyToken, getProfile);
  router.patch("/profile", verifyToken, updateProfile);
  // Get list of all users (for Admin Dashboard)
  router.get("/all", verifyToken, verifyAdmin, getAllUsers);

  // Change a user's role or status (for Admin Dashboard)
  router.patch("/update-role/:uid", verifyToken, verifyAdmin, updateUserRole);
  // Example of using the role verification middleware:

  return router;
};
