const express = require("express");

module.exports = ({ verifyToken, getDb }) => {
  const router = express.Router();

  const { addFavorite, getFavorites, removeFavorite } =
    require("../controllers/favorites.controller")(getDb);

  router.post("/", verifyToken, addFavorite);
  router.get("/", verifyToken, getFavorites);
  router.delete("/:mealId", verifyToken, removeFavorite);

  return router;
};
