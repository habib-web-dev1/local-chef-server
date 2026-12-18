const { withRatings } = require("../meal-ratings");
// local-chef-server/controllers/favorites.controller.js (CORRECTED STRUCTURE)

module.exports = (getDb) => {
  // POST /api/favorites - Add a meal to favorites (Requires verifyToken)
  const addFavorite = async (req, res) => {
    const { favorites, meals, ObjectId } = getDb();
    const { mealId } = req.body;

    // 🎯 FIX: Use req.user.email instead of uid
    const userEmail = req.user.email;

    try {
      const meal = await meals.findOne({ _id: new ObjectId(mealId) });

      // Check if already favorited by THIS user
      const existing = await favorites.findOne({ userEmail, mealId });
      if (existing)
        return res.status(400).send({ message: "Already in favorites" });

      const newFavorite = {
        userEmail, // 🎯 Store the email here
        mealId,
        mealName: meal.foodName,
        createdAt: new Date(),
      };

      await favorites.insertOne(newFavorite);
      res.status(201).send({ message: "Added to favorites" });
    } catch (error) {
      res.status(500).send({ message: "Error" });
    }
  };

  // GET /api/favorites - Get user's favorite meals (Requires verifyToken)
  const getFavorites = async (req, res) => {
    const { favorites } = getDb();

    try {
      const userFavorites = await favorites
        .aggregate([
          // 🎯 FIX: Match by userEmail
          { $match: { userEmail: req.user.email } },
          { $addFields: { convertedId: { $toObjectId: "$mealId" } } },
          {
            $lookup: {
              from: "meals",
              localField: "convertedId",
              foreignField: "_id",
              as: "mealDetails",
            },
          },
          { $unwind: "$mealDetails" },
          { $replaceRoot: { newRoot: "$mealDetails" } },
          ...withRatings,
        ])
        .toArray();

      res.send(userFavorites);
    } catch (error) {
      res.status(500).send({ message: "Error" });
    }
  };

  // DELETE /api/favorites/:mealId - Remove a meal from favorites (Requires verifyToken)
  const removeFavorite = async (req, res) => {
    const db = getDb(); // Correctly get DB accessor
    const favoritesCollection = db.favorites;

    try {
      const result = await favoritesCollection.deleteOne({
        userUid: req.user.uid,
        mealId: req.params.mealId,
      });

      if (result.deletedCount === 0) {
        return res
          .status(404)
          .send({ message: "Favorite not found or already removed" });
      }

      res.send({ message: "Meal removed from favorites" });
    } catch (error) {
      console.error("Error removing favorite:", error);
      res.status(500).send({ message: "Failed to remove favorite" });
    }
  };

  // --- RETURN OBJECT (List all functions available to the router) ---
  return { addFavorite, getFavorites, removeFavorite };
};
