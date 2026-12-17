// local-chef-server/controllers/meals.controller.js (CORRECTED STRUCTURE)

// The entire file must be exported as a function that accepts 'getDb'
module.exports = (getDb) => {
  // --- Helper function to recalculate meal rating ---
  const updateMealRating = async (mealId) => {
    const db = getDb(); // Correct access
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

  // POST /api/meals - Create a new meal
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
      chef, // <--- Get the nested object
    } = req.body;

    const dbUser = req.dbUser; // From verifyChef middleware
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
          chefId: dbUser?.chefId || chef?.chefId || "N/A", // From Admin approval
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
  // GET /api/meals - Public list with search, sort, and pagination
  const getAllMeals = async (req, res) => {
    const { meals: collection } = getDb();
    const { page = 1, limit = 10, search = "", sort, order, category,
      chef, minPrice, maxPrice, minRating, facets } = req.query;
    const limitInt = Number(limit);
    const pageInt = Number(page);
    const invalid = [search, category, chef].some(
      value => value !== undefined && typeof value !== "string"
    ) || [minPrice, maxPrice, minRating].some(
      value => value !== undefined && (typeof value !== "string" ||
        !value.trim() || !Number.isFinite(Number(value)) || Number(value) < 0)
    );
    if (invalid || Number(minPrice) > Number(maxPrice) || Number(minRating) > 5 ||
        !Number.isSafeInteger(pageInt) || pageInt < 1 ||
        !Number.isSafeInteger(limitInt) || limitInt < 1 || limitInt > 1000) {
      return res.status(400).send({ message: "Invalid meal filters or page" });
    }

    const query = {};
    if (search.trim()) {
      const literal = search.trim().replace(/[.*+?^$()|[\]\\]/g, "\\$&");
      query.foodName = { $regex: literal, $options: "i" };
    }
    if (category) query.category = category;
    if (chef) query.$or = [{ "chef.name": chef }, { chefName: chef }];
    if (minPrice !== undefined || maxPrice !== undefined) {
      query.price = {};
      if (minPrice !== undefined) query.price.$gte = Number(minPrice);
      if (maxPrice !== undefined) query.price.$lte = Number(maxPrice);
    }
    if (minRating !== undefined) query.rating = { $gte: Number(minRating) };

    const field = ["price", "rating", "foodName"].includes(sort) ? sort : "createdAt";
    const direction = order === "asc" ? 1 : -1;
    try {
      const [meals, totalItems, categories, names, legacy] = await Promise.all([
        collection.find(query).sort({ [field]: direction, _id: direction })
          .skip((pageInt - 1) * limitInt).limit(limitInt).toArray(),
        collection.countDocuments(query),
        ...(facets === "1" ? ["category", "chef.name", "chefName"].map(
          key => collection.aggregate([{ $group: { _id: "$" + key } }])
            .toArray().then(rows => rows.map(row => row._id))
        ) : []),
      ]);
      const options = values => [...new Set(values.filter(
        value => typeof value === "string" && value.trim()
      ))].sort();
      res.send({
        meals, totalItems,
        totalPages: Math.ceil(totalItems / limitInt),
        currentPage: pageInt,
        ...(categories && { categories: options(categories), chefs: options([...names, ...legacy]) }),
      });
    } catch (error) {
      console.error("Error fetching all meals:", error);
      res.status(500).send({ message: "Failed to fetch meals" });
    }
  };

  // GET /api/meals/:id - Get single meal details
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

  // GET /api/meals/my-meals - Get all meals created by the chef (Requires verifyChef)
  // local-chef-server/controllers/meals.controller.js

  const getChefsMeals = async (req, res) => {
    const db = getDb();
    const mealsCollection = db.meals;

    try {
      // Extract email from the decoded token (verifyToken middleware)
      const chefEmail = req.user?.email;

      if (!chefEmail) {
        return res
          .status(401)
          .send({ message: "Unauthorized: No email in token" });
      }

      // Query by email to ensure we get exactly this chef's meals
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

  // PATCH /api/meals/:id - Update a meal (Requires verifyChef)
  const updateMeal = async (req, res) => {
    const db = getDb();
    const { ObjectId } = db;
    const id = req.params.id;

    try {
      const query = { _id: new ObjectId(id) };

      // 1. Fetch to verify ownership
      const meal = await db.meals.findOne(query);
      if (!meal) return res.status(404).send({ message: "Meal not found" });

      // 2. Security Check (Ensure only the owner updates)
      if (meal.chef.email !== req.user.email) {
        return res.status(403).send({ message: "Unauthorized" });
      }

      // 3. Destructure specifically what you want to allow updating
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

      // Return success:true so the frontend check is easy
      res.send({
        success: true,
        matchedCount: result.matchedCount,
        modifiedCount: result.modifiedCount,
      });
    } catch (error) {
      res.status(500).send({ message: "Update failed", error: error.message });
    }
  };
  // DELETE /api/meals/:id - Delete a meal (Requires verifyChef or verifyAdmin)
  const deleteMeal = async (req, res) => {
    const db = getDb();
    const mealsCollection = db.meals;
    const { ObjectId } = db;
    const id = req.params.id;

    try {
      const query = { _id: new ObjectId(id) };

      // 1. Find the meal first to check ownership
      const meal = await mealsCollection.findOne(query);

      if (!meal) {
        return res
          .status(404)
          .send({ success: false, message: "Meal not found" });
      }

      // 2. Security: Only the chef who created it (or an admin) can delete it
      if (meal.chef.email !== req.user.email && req.dbUser.role !== "admin") {
        return res.status(403).send({
          success: false,
          message: "Forbidden: You cannot delete this meal",
        });
      }

      // 3. Perform the delete
      const result = await mealsCollection.deleteOne(query);

      res.send({ success: true, deletedCount: result.deletedCount });
    } catch (error) {
      console.error("Delete Error:", error);
      res
        .status(500)
        .send({ success: false, message: "Failed to delete meal" });
    }
  };

  // --- RETURN OBJECT (List all functions available to the router) ---
  return {
    createMeal,
    getAllMeals,
    getMealDetails,
    getChefsMeals,
    updateMeal,
    deleteMeal,
    updateMealRating, // Export helper for reviews controller
  };
};
