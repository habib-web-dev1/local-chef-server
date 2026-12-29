const { withStore } = require("../storefronts");
const { mealFields } = require("../meal-options");
const { withRatings } = require("../meal-ratings");
// local-chef-server/controllers/meals.controller.js (CORRECTED STRUCTURE)

// The entire file must be exported as a function that accepts 'getDb'
const kitchen = user => ({ $or: [
  { "chef.uid": user.uid },
  { "chef.uid": null, "chef.email": user.email },
] });

module.exports = (getDb) => {
  // --- Helper function to recalculate meal rating ---
  const updateMealRating = async (mealId) => {
    const { meals, ObjectId } = getDb();
    if (!ObjectId.isValid(mealId)) return;
    const _id = new ObjectId(mealId);
    const [meal] = await meals.aggregate([{ $match: { _id } }, ...withRatings]).toArray();
    if (meal) {
      const { rating, reviewsCount } = meal;
      await meals.updateOne({ _id }, { $set: { rating, reviewsCount } });
    }
  };

  const getSummary = async (_req, res) => {
    const { users, meals, reviews, orders } = getDb();
    const [chefs, dishes, feedback, delivered] = await Promise.all([
      users.countDocuments({ role: "chef", status: "active" }),
      meals.countDocuments({ status: "available", stock: { $ne: 0 } }),
      reviews.countDocuments({ hidden: { $ne: true } }),
      orders.countDocuments({ status: "delivered" }),
    ]);
    res.send({ chefs, dishes, feedback, delivered });
  };

  // POST /api/meals - Create a new meal
  const createMeal = async (req, res) => {
    const db = getDb();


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
        ...mealFields(req.body),
        chef: {
          uid: dbUser.uid,
          name: dbUser.displayName || "Local chef",
          email: dbUser.email,
          chefId: dbUser.chefDetails?.chefId || dbUser.chefId || dbUser.uid,
        },
        status: "available",
        rating: 0,
        reviewsCount: 0,
        createdAt: new Date(),
      };

      const result = await db.meals.insertOne(newMeal);
      res.status(201).send({ success: true, insertedId: result.insertedId });
    } catch (error) {
      if (error instanceof RangeError) return res.status(400).send({ message: error.message });
      res.status(500).send({ success: false, message: "Server error" });
    }
  };
  // GET /api/meals - Public list with search, sort, and pagination
  const getAllMeals = async (req, res) => {
    const { meals: collection } = getDb();
    const { page = 1, limit = 10, search = "", sort, order, category,
      chef, cuisine, diet, exclude, deals, minPrice, maxPrice, minRating, maxMinutes, available, facets } = req.query;
    const limitInt = Number(limit);
    const pageInt = Number(page);
    const categoriesRequested = Array.isArray(category) ? category : [category];
    const invalid = categoriesRequested.length > 30 ||
      (available !== undefined && available !== "1") ||
      (deals !== undefined && deals !== "1") ||
      [search, chef, cuisine, diet, exclude, ...categoriesRequested].some(
      value => value !== undefined && (typeof value !== "string" || value.length > 120)
    ) || [minPrice, maxPrice, minRating, maxMinutes].some(
      value => value !== undefined && (typeof value !== "string" ||
        !value.trim() || !Number.isFinite(Number(value)) || Number(value) < 0)
    );
    if (invalid || Number(minPrice) > Number(maxPrice) || Number(minRating) > 5 ||
        !Number.isSafeInteger(pageInt) || pageInt < 1 ||
        !Number.isSafeInteger(limitInt) || limitInt < 1 || limitInt > 1000) {
      return res.status(400).send({ message: "Invalid meal filters or page" });
    }

    const query = {};
    const literal = term => term.replace(/[.*+?^$()|[\]\\]/g, "\\$&");
    const fields = ["foodName", "category", "cuisine", "ingredients", "dietaryPreferences", "chef.name", "chefName", "description"];
    const words = [...new Set(search.trim().split(/\s+/).filter(Boolean))];
    if (words.length > 12) return res.status(400).send({ message: "Use up to 12 search terms." });
    if (words.length) query.$and = words.map(term => ({
      $or: fields.map(key => ({ [key]: { $regex: literal(term), $options: "i" } })),
    }));
    if (exclude?.trim()) query.ingredients = { $type: "array", $ne: [], $not: { $regex: literal(exclude.trim()), $options: "i" } };
    if (cuisine) query.cuisine = cuisine;
    if (diet) query.dietaryPreferences = diet;
    if (deals) query.discountPercent = { $gt: 0 };
    if (category) query.category = Array.isArray(category) ? { $in: category } : category;
    if (available) Object.assign(query, { status: "available", stock: { $ne: 0 } });
    if (maxMinutes !== undefined) {
      // Use the upper bound of ranges. Unknown estimates must not appear as zero minutes.
      query.$expr = { $let: {
        vars: { estimate: { $regexFind: {
          input: { $convert: { input: "$estimatedDeliveryTime", to: "string", onError: "", onNull: "" } },
          regex: /^\s*(?:\d+\s*[-–]\s*)?(\d+)\s*(?:m|min|mins|minute|minutes)?\s*$/i,
        } } },
        in: { $and: [
          { $ne: ["$$estimate", null] },
          { $lte: [{ $toDouble: { $arrayElemAt: ["$$estimate.captures", 0] } }, Number(maxMinutes)] },
        ] },
      } };
    }
    if (chef) query.$or = [{ "chef.name": chef }, { chefName: chef }];
    if (minPrice !== undefined || maxPrice !== undefined) {
      query.price = {};
      if (minPrice !== undefined) query.price.$gte = Number(minPrice);
      if (maxPrice !== undefined) query.price.$lte = Number(maxPrice);
    }


    const field = ["price", "rating", "foodName"].includes(sort) ? sort : "createdAt";
    const direction = order === "asc" ? 1 : -1;
    const rankByReviews = field === "rating" || minRating !== undefined;
    try {
      if (req.query.open === "1") {
        query["chef.uid"] = { $nin: await require("../kitchens").unavailable(getDb()) };
        query.stock = { $ne: 0 };
        query.status = { $in: ["available", null] };
      }
      const [results, categories, names, legacy, cuisines, diets, bounds] = await Promise.all([
        collection.aggregate([
          { $match: query },
          ...(rankByReviews ? withRatings : []),
          ...(minRating === undefined ? [] : [{ $match: { rating: { $gte: Number(minRating) } } }]),
          { $facet: {
            meals: [{ $sort: { [field]: direction, _id: direction } },
              { $skip: (pageInt - 1) * limitInt }, { $limit: limitInt }, ...(rankByReviews ? [] : withRatings), ...withStore,
              { $project: { ...require("./public-card"), "chef.uid": 1, rating: 1, reviewsCount: 1, deliveryZones: 1, ingredients: 1 } }],
            totals: [{ $count: "count" }],
          } },
        ]).toArray(),
        ...(facets === "1" ? [...["category", "chef.name", "chefName", "cuisine", "dietaryPreferences"].map(
          key => collection.aggregate([{ $group: { _id: "$" + key } }])
            .toArray().then(rows => rows.map(row => row._id))
        ), collection.aggregate([
          { $match: { price: { $type: "number", $gte: 0 } } },
          { $group: { _id: null, min: { $min: "$price" }, max: { $max: "$price" } } },
        ]).toArray()] : []),
      ]);
      const [{ meals, totals }] = results;
      const totalItems = totals[0]?.count ?? 0;
      const options = values => [...new Set(values.filter(
        value => typeof value === "string" && value.trim()
      ))].sort();
      res.send({
        meals, totalItems,
        totalPages: Math.ceil(totalItems / limitInt),
        currentPage: pageInt,
        ...(bounds?.length && { priceRange: { min: bounds[0].min, max: bounds[0].max } }),
        ...(categories && { categories: options(categories), chefs: options([...names, ...legacy]),
          cuisines: options(cuisines), diets: options(diets.flat()) }),
      });
    } catch (error) {
      console.error("Error fetching all meals:", error.name);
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
      const [meal] = await mealsCollection.aggregate([
        { $match: { _id: new ObjectId(id) } }, ...withRatings, ...withStore,
        { $project: { ...require("./public-card"), "chef.uid": 1, rating: 1, reviewsCount: 1, deliveryZones: 1, ingredients: 1, updatedAt: 1 } },
      ]).toArray();

      if (!meal) {
        return res.status(404).send({ message: "Meal not found" });
      }

      res.send(meal);
    } catch (error) {
      console.error("Error fetching meal details:", error.name);
      res.status(500).send({ message: "Failed to fetch meal details" });
    }
  };

  // GET /api/meals/my-meals - Get all meals created by the chef (Requires verifyChef)
  // local-chef-server/controllers/meals.controller.js

  const getChefsMeals = async (req, res) => {
    const db = getDb();
    const mealsCollection = db.meals;

    try {
      const query = kitchen(req.user);

      const meals = await mealsCollection
        .aggregate([{ $match: query }, ...withRatings, { $sort: { createdAt: -1 } }])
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
      const query = { _id: new ObjectId(id), ...kitchen(req.user) };

      // Fetch only meals owned by this kitchen.
      const meal = await db.meals.findOne(query);
      if (!meal) return res.status(404).send({ message: "Meal not found" });

      const fields = mealFields(req.body, meal);
      if ("stock" in fields) {
        if (req.body.previousStock !== undefined && req.body.previousStock !== (meal.stock ?? null)) {
          return res.status(409).send({ message: "Stock changed. Reload the meal and try again." });
        }
        query.stock = meal.stock ?? null;
      }
      const result = await db.meals.updateOne(query, {
        $set: { ...fields, updatedAt: new Date() },
      });
      if (!result.matchedCount) return res.status(409).send({
        message: "Stock changed while you were editing. Reload the meal and try again.",
      });
      res.send({
        success: true,
        matchedCount: result.matchedCount,
        modifiedCount: result.modifiedCount,
      });
    } catch (error) {
      if (error instanceof RangeError) return res.status(400).send({ message: error.message });
      res.status(500).send({ message: "Update failed" });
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

      if (req.dbUser.role !== "admin") Object.assign(query, kitchen(req.user));
      const result = await mealsCollection.deleteOne(query);
      if (!result.deletedCount) return res.sendStatus(403);
      res.send({ success: true, deletedCount: result.deletedCount });
    } catch (error) {
      console.error("Delete Error:", error.name);
      res
        .status(500)
        .send({ success: false, message: "Failed to delete meal" });
    }
  };

  // --- RETURN OBJECT (List all functions available to the router) ---
  return {
    createMeal,
    getAllMeals,
    getSummary,
    getMealDetails,
    getChefsMeals,
    updateMeal,
    deleteMeal,
    updateMealRating, // Export helper for reviews controller
  };
};
