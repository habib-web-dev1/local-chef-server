module.exports = (getDb) => {
  const addFavorite = async (req, res) => {
    const { favorites, meals, ObjectId } = getDb();
    const { mealId } = req.body;

    const userEmail = req.user.email;

    try {
      const meal = await meals.findOne({ _id: new ObjectId(mealId) });

      const existing = await favorites.findOne({ userEmail, mealId });
      if (existing)
        return res.status(400).send({ message: "Already in favorites" });

      const newFavorite = {
        userEmail,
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

  const getFavorites = async (req, res) => {
    const { favorites } = getDb();

    try {
      const userFavorites = await favorites
        .aggregate([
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
        ])
        .toArray();

      res.send(userFavorites);
    } catch (error) {
      res.status(500).send({ message: "Error" });
    }
  };

  const removeFavorite = async (req, res) => {
    const db = getDb();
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

  return { addFavorite, getFavorites, removeFavorite };
};
