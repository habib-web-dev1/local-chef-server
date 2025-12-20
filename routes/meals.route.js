const express = require("express");
const usersController = require("../controllers/users.controller");

module.exports = ({ verifyToken, getDb }) => {
  const router = express.Router();
  const { verifyChef } = usersController(getDb);

  const {
    createMeal,
    getAllMeals,
    getMealDetails,
    getChefsMeals,
    updateMeal,
    deleteMeal,
  } = require("../controllers/meals.controller")(getDb);

  router.get("/my-meals", verifyToken, verifyChef, getChefsMeals);
  router.get("/", getAllMeals);
  router.get("/:id", getMealDetails);
  router.post("/", verifyToken, verifyChef, createMeal);
  router.patch("/:id", verifyToken, verifyChef, updateMeal);
  router.delete("/:id", verifyToken, verifyChef, deleteMeal);

  return router;
};
