// local-chef-server/routes/reviews.route.js (CORRECTED STRUCTURE)

const express = require("express");

// Import the meals controller setup function to get the helper function
const mealsController = require("../controllers/meals.controller");

// The module must accept the required dependencies: verifyToken and getDb
module.exports = ({ verifyToken, getDb }) => {
  const router = express.Router();

  // 1. Get the updateMealRating helper function from the meals controller
  // Note: We only need this specific helper, not the whole meals controller return.
  const { updateMealRating } = mealsController(getDb);

  // 2. Initialize the reviews controller, passing BOTH getDb AND updateMealRating
  const {
    submitReview,
    getMealReviews,
    getMyReviews,
    updateReview,
    deleteReview,
    getLatestReviews,
  } = require("../controllers/reviews.controller")(getDb, updateMealRating);

  // --- Routes ---
  router.get("/", getLatestReviews);
  router.post("/", verifyToken, submitReview);
  router.get("/meal/:mealId", getMealReviews);
  router.get("/my-reviews", verifyToken, getMyReviews);
  router.patch("/:id", verifyToken, updateReview);
  router.delete("/:id", verifyToken, deleteReview);

  return router;
};
