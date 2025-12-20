const express = require("express");
const mealsController = require("../controllers/meals.controller");

module.exports = ({ verifyToken, getDb }) => {
  const router = express.Router();

  const { updateMealRating } = mealsController(getDb);

  const {
    submitReview,
    getMealReviews,
    getMyReviews,
    updateReview,
    deleteReview,
    getLatestReviews,
  } = require("../controllers/reviews.controller")(getDb, updateMealRating);

  router.get("/", getLatestReviews);
  router.post("/", verifyToken, submitReview);
  router.get("/meal/:mealId", getMealReviews);
  router.get("/my-reviews", verifyToken, getMyReviews);
  router.patch("/:id", verifyToken, updateReview);
  router.delete("/:id", verifyToken, deleteReview);

  return router;
};
