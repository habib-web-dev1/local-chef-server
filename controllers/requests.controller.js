module.exports = (getDb, updateMealRating) => {
  const submitReview = async (req, res) => {
    const db = getDb();
    const reviewsCollection = db.reviews;
    const mealsCollection = db.meals;
    const usersCollection = db.users;
    const { ObjectId } = db;
    const { mealId, rating, comment } = req.body;
    const userUid = req.user.uid;

    if (!ObjectId.isValid(mealId))
      return res.status(400).send({ message: "Invalid Meal ID" });

    try {
      const meal = await mealsCollection.findOne({ _id: new ObjectId(mealId) });
      const user = await usersCollection.findOne({ uid: userUid });

      if (!meal || !user) {
        return res.status(404).send({ message: "Meal or User not found" });
      }

      const existingReview = await reviewsCollection.findOne({
        userUid,
        mealId,
      });
      if (existingReview) {
        return res.status(400).send({
          message: "You have already submitted a review for this meal.",
        });
      }
      const newReview = {
        mealId,
        mealName: meal.foodName,
        userUid,
        userName: user.displayName || req.user.name,
        userEmail: user.email || req.user.email,
        rating,
        comment,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      const result = await reviewsCollection.insertOne(newReview);

      await updateMealRating(mealId);
      res.status(201).send({
        message: "Review submitted successfully",
        review: { _id: result.insertedId, ...newReview },
      });
    } catch (error) {
      console.error("Error submitting review:", error);
      res.status(500).send({ message: "Failed to submit review" });
    }
  };

  const getMealReviews = async (req, res) => {
    const db = getDb();
    const reviewsCollection = db.reviews;

    try {
      const reviews = await reviewsCollection
        .find({ mealId: req.params.mealId })
        .sort({ createdAt: -1 })
        .toArray();
      res.send(reviews);
    } catch (error) {
      console.error("Error fetching meal reviews:", error);
      res.status(500).send({ message: "Failed to fetch reviews" });
    }
  };

  const getMyReviews = async (req, res) => {
    const db = getDb();
    const reviewsCollection = db.reviews;
    try {
      const reviews = await reviewsCollection
        .find({ userUid: req.user.uid })
        .sort({ createdAt: -1 })
        .toArray();
      res.send(reviews);
    } catch (error) {
      console.error("Error fetching user reviews:", error);
      res.status(500).send({ message: "Failed to fetch reviews" });
    }
  };

  const updateReview = async (req, res) => {
    const db = getDb();
    const reviewsCollection = db.reviews;
    const { ObjectId } = db;
    const { comment, rating } = req.body;
    const id = req.params.id;

    const updateDoc = {
      $set: {
        comment,
        ...(rating && { rating: parseFloat(rating) }),
        updatedAt: new Date(),
      },
    };
    if (!ObjectId.isValid(id))
      return res.status(400).send({ message: "Invalid ID" });

    try {
      const filter = { _id: new ObjectId(id), userUid: req.user.uid };
      const updateDoc = {
        $set: {
          comment,
          rating: parseFloat(rating),
          updatedAt: new Date(),
        },
      };

      const updatedReview = await reviewsCollection.findOneAndUpdate(
        filter,
        updateDoc,
        { returnDocument: "after" }
      );

      if (!updatedReview) {
        return res
          .status(404)
          .send({ message: "Review not found or unauthorized" });
      }
      await updateMealRating(updatedReview.mealId);
      res.send({ message: "Review updated", review: updatedReview });
    } catch (error) {
      console.error("Update Review Error:", error);
      res.status(500).send({ message: "Update failed" });
    }
  };

  const deleteReview = async (req, res) => {
    const db = getDb();
    const reviewsCollection = db.reviews;
    const { ObjectId } = db;
    const id = req.params.id;

    try {
      const review = await reviewsCollection.findOne({
        _id: new ObjectId(id),
        userUid: req.user.uid,
      });
      if (!review) return res.status(404).send({ message: "Review not found" });

      const result = await reviewsCollection.deleteOne({
        _id: new ObjectId(id),
      });
      if (result.deletedCount > 0) {
        await updateMealRating(review.mealId);
      }

      res.send({ message: "Review deleted successfully" });
    } catch (error) {
      res.status(500).send({ message: "Delete failed" });
    }
  };

  return {
    submitReview,
    getMealReviews,
    getMyReviews,
    updateReview,
    deleteReview,
  };
};
