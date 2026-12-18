const { reviewFilter } = require("../meal-ratings");
// local-chef-server/controllers/reviews.controller.js (CORRECTED STRUCTURE)

// This controller now accepts getDb AND the meal rating helper function
module.exports = (getDb, updateMealRating) => {
  // POST /api/reviews - Submit a new review (Requires verifyToken)
  const submitReview = async (req, res) => {
    const { reviews, meals, users, ObjectId } = getDb();
    const { mealId, rating, comment } = req.body; // Expects 'mealId' from frontend
    if (!["number", "string"].includes(typeof rating) || ![1,2,3,4,5].includes(Number(rating)))
      return res.status(400).send({ message: "Choose a rating from 1 to 5" });
    const userEmail = req.user.email;

    if (!ObjectId.isValid(mealId))
      return res.status(400).send({ message: "Invalid Meal ID" });

    try {
      // 1. Check if user already reviewed this SPECIFIC foodId
      const existingReview = await reviews.findOne({
        reviewerEmail: userEmail,
        ...reviewFilter(mealId),
      });

      if (existingReview) {
        return res
          .status(400)
          .send({ message: "You already reviewed this meal." });
      }

      const meal = await meals.findOne({ _id: new ObjectId(mealId) });
      if (!meal) return res.status(404).send({ message: "Meal not found" });
      const user = await users.findOne({ email: userEmail });

      // 2. Create the document in your exact MongoDB format
      const newReview = {
        foodId: mealId,
        mealName: meal.foodName,
        reviewerEmail: userEmail,
        reviewerName: user?.displayName || req.user.name,
        reviewerImage: user?.photoURL || req.user.image,
        rating: parseFloat(rating),
        comment,
        createdAt: new Date(),
      };

      const result = await reviews.insertOne(newReview);
      await updateMealRating(mealId);

      res.status(201).send({
        message: "Success",
        review: { _id: result.insertedId, ...newReview },
      });
    } catch (error) {
      res.status(500).send({ message: "Failed to submit review" });
    }
  };

  // GET /api/reviews/meal/:mealId - Fetch reviews for a specific meal (Public)
  const getMealReviews = async (req, res) => {
    const db = getDb();
    const reviewsCollection = db.reviews;

    try {
      // 🎯 FIX: Use 'foodId' instead of 'mealId' to match your database structure
      const reviews = await reviewsCollection
        .find(reviewFilter(req.params.mealId))
        .sort({ createdAt: -1 })
        .toArray();

      res.send(reviews);
    } catch (error) {
      console.error("Error fetching meal reviews:", error);
      res.status(500).send({ message: "Failed to fetch reviews" });
    }
  };

  // GET /api/reviews/my-reviews - Fetch all reviews by the current user (Requires verifyToken)
  const getMyReviews = async (req, res) => {
    const db = getDb();
    const reviewsCollection = db.reviews;
    try {
      const reviews = await reviewsCollection
        .find({ reviewerEmail: req.user.email }) // Match the field used in submitReview
        .sort({ createdAt: -1 })
        .toArray();
      res.send(reviews);
    } catch (error) {
      res.status(500).send({ message: "Failed to fetch reviews" });
    }
  };

  // PATCH /api/reviews/:id - Update a user's review (Requires verifyToken)
  const updateReview = async (req, res) => {
    const { reviews, ObjectId } = getDb(); // Destructure from getDb
    const { comment, rating } = req.body;
    if (!["number", "string"].includes(typeof rating) || ![1,2,3,4,5].includes(Number(rating)))
      return res.status(400).send({ message: "Choose a rating from 1 to 5" });
    const id = req.params.id; // Review _id
    const userEmail = req.user.email; // From verifyToken

    if (!ObjectId.isValid(id))
      return res.status(400).send({ message: "Invalid Review ID" });

    try {
      // 🎯 Filter using reviewerEmail to match your DB format
      const filter = {
        _id: new ObjectId(id),
        reviewerEmail: userEmail,
      };

      const updateDoc = {
        $set: {
          comment,
          rating: parseFloat(rating),
          updatedAt: new Date(),
        },
      };

      // Find and update
      const result = await reviews.findOneAndUpdate(
        filter,
        updateDoc,
        { returnDocument: "after" } // Returns the updated document
      );

      // MongoDB Node driver returns the document in result (or result.value depending on version)
      const updatedReview = result?.value || result;

      if (!updatedReview) {
        return res
          .status(404)
          .send({ message: "Review not found or unauthorized" });
      }

      // 🎯 Use foodId (from your DB format) to update the meal's average rating
      await updateMealRating(updatedReview.foodId ?? updatedReview.mealId);

      res.send({
        message: "Review updated successfully",
        review: updatedReview,
      });
    } catch (error) {
      console.error("Update Error:", error);
      res.status(500).send({ message: "Update failed" });
    }
  };
  // DELETE /api/reviews/:id - Delete a user's review (Requires verifyToken)
  const deleteReview = async (req, res) => {
    const { reviews, ObjectId } = getDb();
    const id = req.params.id; // This is the Review's _id
    const userEmail = req.user.email;

    try {
      // 1. Find the review first to get the foodId (needed to update meal rating later)
      const review = await reviews.findOne({
        _id: new ObjectId(id),
        reviewerEmail: userEmail, // 🎯 Use reviewerEmail to match your DB
      });

      if (!review) {
        return res
          .status(404)
          .send({ message: "Review not found or unauthorized" });
      }

      // 2. Perform the deletion
      const result = await reviews.deleteOne({ _id: new ObjectId(id) });

      if (result.deletedCount > 0) {
        // 3. Recalculate the rating for the meal this review belonged to
        // In your DB, the meal's ID is stored as 'foodId'
        await updateMealRating(review.foodId ?? review.mealId);
      }

      res.send({ message: "Review deleted successfully" });
    } catch (error) {
      res.status(500).send({ message: "Delete failed" });
    }
  };
  const getLatestReviews = async (req, res) => {
    const { reviews } = getDb(); // Access the reviews collection
    try {
      const result = await reviews
        .find()
        .sort({ createdAt: -1 }) // Get newest reviews first
        .limit(6) // Limit to 6 for the Home page
        .toArray();
      res.send(result);
    } catch (error) {
      console.error("Error fetching global reviews:", error);
      res.status(500).send({ message: "Failed to fetch reviews" });
    }
  };
  // --- RETURN OBJECT (List all functions available to the router) ---
  return {
    submitReview,
    getMealReviews,
    getMyReviews,
    updateReview,
    deleteReview,
    getLatestReviews,
  };
};
