// local-chef-server/routes/favorites.route.js (CORRECTED STRUCTURE)

const express = require("express");

// The module must accept the required dependencies: verifyToken and getDb
module.exports = ({ verifyToken, getDb }) => {
  const router = express.Router();

  // Call the favorites controller setup function, passing getDb, and destructure the handlers
  const { addFavorite, getFavorites, removeFavorite } =
    require("../controllers/favorites.controller")(getDb);

  // --- Routes ---
  router.post("/", verifyToken, addFavorite);
  router.get("/", verifyToken, getFavorites);
  router.delete("/:mealId", verifyToken, removeFavorite);

  return router;
};
