module.exports = (getDb, updateMealRating) => {
  const submitReview = async (req, res) => {
    const { reviews, meals, users, ObjectId } = getDb();
    const { mealId, rating, comment } = req.body;
    const userEmail = req.user.email;

    if (!ObjectId.isValid(mealId))
      return res.status(400).send({ message: "Invalid Meal ID" });

    try {
      const existingReview = await reviews.findOne({
        reviewerEmail: userEmail,
        foodId: mealId,
      });

      if (existingReview) {
        return res
          .status(400)
          .send({ message: "You already reviewed this meal." });
      }

      const meal = await meals.findOne({ _id: new ObjectId(mealId) });
      const user = await users.findOne({ email: userEmail });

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

  const getMealReviews = async (req, res) => {
    const db = getDb();
    const reviewsCollection = db.reviews;

    try {
      const reviews = await reviewsCollection
        .find({ foodId: req.params.mealId })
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
        .find({ reviewerEmail: req.user.email })
        .sort({ createdAt: -1 })
        .toArray();
      res.send(reviews);
    } catch (error) {
      res.status(500).send({ message: "Failed to fetch reviews" });
    }
  };

  const updateReview = async (req, res) => {
    const { reviews, ObjectId } = getDb();
    const { comment, rating } = req.body;
    const id = req.params.id;
    const userEmail = req.user.email;

    if (!ObjectId.isValid(id))
      return res.status(400).send({ message: "Invalid Review ID" });

    try {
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

      const result = await reviews.findOneAndUpdate(filter, updateDoc, {
        returnDocument: "after",
      });

      const updatedReview = result.value || result;

      if (!updatedReview) {
        return res
          .status(404)
          .send({ message: "Review not found or unauthorized" });
      }

      await updateMealRating(updatedReview.foodId);

      res.send({
        message: "Review updated successfully",
        review: updatedReview,
      });
    } catch (error) {
      console.error("Update Error:", error);
      res.status(500).send({ message: "Update failed" });
    }
  };

  const deleteReview = async (req, res) => {
    const { reviews, ObjectId } = getDb();
    const id = req.params.id;
    const userEmail = req.user.email;

    try {
      const review = await reviews.findOne({
        _id: new ObjectId(id),
        reviewerEmail: userEmail,
      });

      if (!review) {
        return res
          .status(404)
          .send({ message: "Review not found or unauthorized" });
      }

      const result = await reviews.deleteOne({ _id: new ObjectId(id) });

      if (result.deletedCount > 0) {
        await updateMealRating(review.foodId);
      }

      res.send({ message: "Review deleted successfully" });
    } catch (error) {
      res.status(500).send({ message: "Delete failed" });
    }
  };

  const getLatestReviews = async (req, res) => {
    const { reviews } = getDb();
    try {
      const result = await reviews
        .find()
        .sort({ createdAt: -1 })
        .limit(6)
        .toArray();
      res.send(result);
    } catch (error) {
      console.error("Error fetching global reviews:", error);
      res.status(500).send({ message: "Failed to fetch reviews" });
    }
  };

  return {
    submitReview,
    getMealReviews,
    getMyReviews,
    updateReview,
    deleteReview,
    getLatestReviews,
  };
};
