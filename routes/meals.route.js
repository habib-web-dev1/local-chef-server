const express = require("express");
const usersController = require("../controllers/users.controller");

module.exports = ({ verifyToken, getDb }) => {
  const router = express.Router();

  // 1. Get role verification
  const { verifyChef } = usersController(getDb);

  // 2. Get meal handlers
  const {
    createMeal,
    getAllMeals,
    getSummary,
    getMealDetails,
    getChefsMeals,
    updateMeal,
    deleteMeal,
  } = require("../controllers/meals.controller")(getDb);

  // --- Routes ---

  // Public Routes (No token needed)
  // 1. SPECIFIC ROUTES FIRST (Crucial)
  router.get("/my-meals", verifyToken, verifyChef, getChefsMeals);

  // 2. PUBLIC LIST
  const { picks } = require("../controllers/picks");
  router.post("/suggested", picks(getDb));
  router.post("/for-you", verifyToken, picks(getDb));
  router.get("/discovery", require("../controllers/discovery")(getDb));
  router.get("/summary", getSummary);
  router.get("/", getAllMeals);

  // 3. DYNAMIC ROUTES LAST
  // If this is on top, it treats "my-meals" as an ":id"
  router.get("/:id", getMealDetails);

  // Chef Protected Writes
  router.post("/", verifyToken, verifyChef, createMeal);
  router.patch("/:id", verifyToken, verifyChef, updateMeal);
  router.delete("/:id", verifyToken, verifyChef, deleteMeal);

  return router;
};
