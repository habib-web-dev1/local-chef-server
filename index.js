// local-chef-server/index.js (CORRECTED & FINAL STRUCTURE)

const express = require("express");
const cors = require("cors");
// Import native MongoDB Driver essentials
const { MongoClient, ServerApiVersion, ObjectId } = require("mongodb");
const cookieParser = require("cookie-parser");
const jwt = require("jsonwebtoken");
require("dotenv").config();

const port = process.env.PORT || 5000;
const uri = process.env.DATABASE_URI;
const app = express();
app.use(express.json());
app.use(
  cors({
    origin: [
      process.env.CLIENT_URL,
      "https://local-chef-client.vercel.app",
      "http://localhost:5173",
    ],
    credentials: true,
  })
);

// --- Database Connection using native driver ---
const client = new MongoClient(uri, {
  serverApi: {
    version: ServerApiVersion.v1,
    strict: true,
    deprecationErrors: true,
  },
});

async function run() {
  try {
    // await client.connect();
    const db = client.db("LocalChefBazaarDB"); // Your Database Name

    const collections = {
      users: db.collection("users"),
      meals: db.collection("meals"),
      orders: db.collection("orders"),
      reviews: db.collection("reviews"),
      favorites: db.collection("favorites"),
      requests: db.collection("requests"),
      ObjectId: ObjectId, // Expose ObjectId utility
    };

    console.log("MongoDB connected successfully."); // --- Middleware ---

    // --- Custom JWT Middleware (Verification Logic) ---

    // const verifyToken = (req, res, next) => {
    //   const token = req.cookies?.token; // Ensure this matches the name in res.cookie

    //   if (!token) {
    //     // This is where your 401 is likely coming from
    //     return res.status(401).send({ message: "No token provided" });
    //   }

    //   jwt.verify(token, process.env.ACCESS_TOKEN_SECRET, (err, decoded) => {
    //     if (err) {
    //       return res.status(401).send({ message: "Invalid or expired token" });
    //     }
    //     req.user = decoded;
    //     next();
    //   });
    // };
    const verifyToken = (req, res, next) => {
      const authHeader = req.headers.authorization;

      if (!authHeader || !authHeader.startsWith("Bearer ")) {
        return res
          .status(401)
          .send({ message: "No token provided or invalid format" });
      }

      const token = authHeader.split(" ")[1];

      jwt.verify(token, process.env.ACCESS_TOKEN_SECRET, (err, decoded) => {
        if (err) {
          return res.status(401).send({ message: "Invalid or expired token" });
        }
        req.user = decoded;
        next();
      });
    };

    // --- Centralized Database Accessor Function ---
    // This is the function passed to all routes/controllers
    const getDb = () => collections;
    const dependencies = { getDb, verifyToken }; //
    const authRoutes = require("./routes/auth.route");
    const mealsController = require("./controllers/meals.controller")(getDb);
    const { updateMealRating } = mealsController;
    // ALL OTHER ROUTES MUST ACCEPT THE DEPENDENCIES OBJECT
    const userRoutes = require("./routes/users.route")(dependencies);
    const mealRoutes = require("./routes/meals.route")(dependencies);
    const orderRoutes = require("./routes/orders.route")(dependencies);
    const reviewRoutes = require("./routes/reviews.route")(
      dependencies,
      updateMealRating
    );
    const favoriteRoutes = require("./routes/favorites.route")(dependencies);
    const adminRoutes = require("./routes/admin.route")(dependencies);
    const paymentRoutes = require("./routes/payment.route")(dependencies);

    app.use("/auth", authRoutes);
    app.use("/users", userRoutes);
    app.use("/meals", mealRoutes);
    app.use("/orders", orderRoutes);
    app.use("/reviews", reviewRoutes);
    app.use("/favorites", favoriteRoutes);
    app.use("/admin", adminRoutes);
    app.use("/payment", paymentRoutes); // --- Health Check Endpoint ---

    // --- Start Server ---
  } catch (err) {
    console.error("MongoDB connection error:", err);
    process.exit(1);
  }
}
app.get("/", (req, res) => {
  res.send("LocalChefBazaar Server is running!");
});
run();
app.listen(port, () => {
  console.log(`Server is running on port ${port}`);
});
module.exports = app;
