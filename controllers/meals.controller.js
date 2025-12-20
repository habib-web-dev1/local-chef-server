module.exports = (getDb) => {
  const updateMealRating = async (mealId) => {
    const db = getDb();
    const reviewsCollection = db.reviews;
    const mealsCollection = db.meals;
    const { ObjectId } = db;

    const aggregateResult = await reviewsCollection
      .aggregate([
        { $match: { mealId } },
        {
          $group: {
            _id: "$mealId",
            averageRating: { $avg: "$rating" },
            count: { $sum: 1 },
          },
        },
      ])
      .toArray();

    try {
      if (aggregateResult.length > 0) {
        const { averageRating, count } = aggregateResult[0];
        await mealsCollection.updateOne(
          { _id: new ObjectId(mealId) },
          {
            $set: {
              rating: parseFloat(averageRating.toFixed(1)),
              reviewsCount: count,
              updatedAt: new Date(),
            },
          }
        );
      } else {
        await mealsCollection.updateOne(
          { _id: new ObjectId(mealId) },
          { $set: { rating: 0, reviewsCount: 0, updatedAt: new Date() } }
        );
      }
    } catch (e) {
      console.error("Failed to update meal rating:", e);
    }
  };

  const createMeal = async (req, res) => {
    const db = getDb();
    const {
      foodName,
      foodImage,
      price,
      category,
      description,
      portion,
      ingredients,
      estimatedDeliveryTime,
      chef,
    } = req.body;

    const dbUser = req.dbUser;
    if (dbUser?.status === "fraud") {
      return res.status(403).send({
        success: false,
        message:
          "Your chef account is flagged for fraud. You cannot create new meals.",
      });
    }
    try {
      const newMeal = {
        foodName,
        foodImage,
        category,
        description,
        portion,
        price: parseFloat(price),
        ingredients: Array.isArray(ingredients) ? ingredients : [],
        estimatedDeliveryTime,
        chef: {
          uid: dbUser?.uid || chef?.uid,
          name: dbUser?.displayName || chef?.name,
          email: dbUser?.email || chef?.email,
          chefId: dbUser?.chefId || chef?.chefId || "N/A",
        },
        status: "available",
        rating: 0,
        reviewsCount: 0,
        createdAt: new Date(),
      };

      const result = await db.meals.insertOne(newMeal);
      res.status(201).send({ success: true, insertedId: result.insertedId });
    } catch (error) {
      res.status(500).send({ success: false, message: "Server error" });
    }
  };

  const getAllMeals = async (req, res) => {
    const db = getDb();
    const mealsCollection = db.meals;
    const {
      page = 1,
      limit = 10,
      search = "",
      sort = "createdAt",
      order = "desc",
    } = req.query;

    const limitInt = parseInt(limit);
    const pageInt = parseInt(page);

    const query = search ? { foodName: { $regex: search, $options: "i" } } : {};
    const sortValue = order === "desc" ? -1 : 1;
    const sortOption = { [sort]: sortValue };
    if (sort === "rating") sortOption[sort] = order === "desc" ? -1 : 1;
    if (sort === "createdAt") sortOption[sort] = -1;

    try {
      const meals = await mealsCollection
        .find(query)
        .sort(sortOption)
        .limit(limitInt)
        .skip((pageInt - 1) * limitInt)
        .toArray();

      const count = await mealsCollection.countDocuments(query);
      res.send({
        meals,
        totalPages: Math.ceil(count / limitInt),
        currentPage: pageInt,
      });
    } catch (error) {
      console.error("Error fetching all meals:", error);
      res.status(500).send({ message: "Failed to fetch meals" });
    }
  };

  const getMealDetails = async (req, res) => {
    const db = getDb();
    const mealsCollection = db.meals;
    const { ObjectId } = db;

    const id = req.params.id;

    if (!ObjectId.isValid(id)) {
      return res.status(400).send({ message: "Invalid Meal ID" });
    }

    try {
      const meal = await mealsCollection.findOne({ _id: new ObjectId(id) });

      if (!meal) {
        return res.status(404).send({ message: "Meal not found" });
      }

      res.send(meal);
    } catch (error) {
      console.error("Error fetching meal details:", error);
      res.status(500).send({ message: "Failed to fetch meal details" });
    }
  };

  const getChefsMeals = async (req, res) => {
    const db = getDb();
    const mealsCollection = db.meals;

    try {
      const chefEmail = req.user?.email;

      if (!chefEmail) {
        return res
          .status(401)
          .send({ message: "Unauthorized: No email in token" });
      }
      const query = { "chef.email": chefEmail };

      const meals = await mealsCollection
        .find(query)
        .sort({ createdAt: -1 })
        .toArray();
      res.send(meals);
    } catch (error) {
      res.status(500).send({ message: "Failed to fetch meals" });
    }
  };

  const updateMeal = async (req, res) => {
    const db = getDb();
    const { ObjectId } = db;
    const id = req.params.id;

    try {
      const query = { _id: new ObjectId(id) };
      const meal = await db.meals.findOne(query);
      if (!meal) return res.status(404).send({ message: "Meal not found" });

      if (meal.chef.email !== req.user.email) {
        return res.status(403).send({ message: "Unauthorized" });
      }

      const { foodName, price, ingredients, estimatedDeliveryTime } = req.body;

      const updateDoc = {
        $set: {
          foodName,
          price: parseFloat(price),
          ingredients: Array.isArray(ingredients) ? ingredients : [],
          estimatedDeliveryTime,
          updatedAt: new Date(),
        },
      };

      const result = await db.meals.updateOne(query, updateDoc);
      res.send({
        success: true,
        matchedCount: result.matchedCount,
        modifiedCount: result.modifiedCount,
      });
    } catch (error) {
      res.status(500).send({ message: "Update failed", error: error.message });
    }
  };

  const deleteMeal = async (req, res) => {
    const db = getDb();
    const mealsCollection = db.meals;
    const { ObjectId } = db;
    const id = req.params.id;

    try {
      const query = { _id: new ObjectId(id) };
      const meal = await mealsCollection.findOne(query);

      if (!meal) {
        return res
          .status(404)
          .send({ success: false, message: "Meal not found" });
      }

      if (meal.chef.email !== req.user.email && req.dbUser.role !== "admin") {
        return res.status(403).send({
          success: false,
          message: "Forbidden: You cannot delete this meal",
        });
      }

      const result = await mealsCollection.deleteOne(query);
      res.send({ success: true, deletedCount: result.deletedCount });
    } catch (error) {
      console.error("Delete Error:", error);
      res
        .status(500)
        .send({ success: false, message: "Failed to delete meal" });
    }
  };

  return {
    createMeal,
    getAllMeals,
    getMealDetails,
    getChefsMeals,
    updateMeal,
    deleteMeal,
    updateMealRating,
  };
};
