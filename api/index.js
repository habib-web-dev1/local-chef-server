const express = require("express");
const cors = require("cors");
const { MongoClient, ServerApiVersion, ObjectId } = require("mongodb");
const cookieParser = require("cookie-parser");
const jwt = require("jsonwebtoken");
require("dotenv").config();

// const port = process.env.PORT || 5000;
const uri = process.env.DATABASE_URI;
const app = express();
app.use(
  cors({
    origin: process.env.CLIENT_URL,
    credentials: true,
    methods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
  })
);
app.use(express.json());
app.use(cookieParser());

const client = new MongoClient(uri, {
  serverApi: {
    version: ServerApiVersion.v1,
    strict: true,
    deprecationErrors: true,
  },
});

async function run() {
  try {
    client.connect();
    const db = client.db("LocalChefBazaarDB");
    const collections = {
      users: db.collection("users"),
      meals: db.collection("meals"),
      orders: db.collection("orders"),
      reviews: db.collection("reviews"),
      favorites: db.collection("favorites"),
      requests: db.collection("requests"),
      ObjectId: ObjectId,
    };

    console.log("MongoDB connected successfully.");

    const verifyToken = (req, res, next) => {
      const token = req.cookies?.token;

      if (!token) {
        return res.status(401).send({ message: "No token provided" });
      }

      jwt.verify(token, process.env.ACCESS_TOKEN_SECRET, (err, decoded) => {
        if (err) {
          return res.status(401).send({ message: "Invalid or expired token" });
        }
        req.user = decoded;
        next();
      });
    };

    const getDb = () => collections;
    const dependencies = { getDb, verifyToken }; //
    const authRoutes = require("../routes/auth.route");
    const mealsController = require("../controllers/meals.controller")(getDb);
    const { updateMealRating } = mealsController;
    const userRoutes = require("../routes/users.route")(dependencies);
    const mealRoutes = require("../routes/meals.route")(dependencies);
    const orderRoutes = require("../routes/orders.route")(dependencies);
    const reviewRoutes = require("../routes/reviews.route")(
      dependencies,
      updateMealRating
    );
    const favoriteRoutes = require("../routes/favorites.route")(dependencies);
    const adminRoutes = require("../routes/admin.route")(dependencies);
    const paymentRoutes = require("../routes/payment.route")(dependencies);

    app.use("/auth", authRoutes);
    app.use("/users", userRoutes);
    app.use("/meals", mealRoutes);
    app.use("/orders", orderRoutes);
    app.use("/reviews", reviewRoutes);
    app.use("/favorites", favoriteRoutes);
    app.use("/admin", adminRoutes);
    app.use("/payment", paymentRoutes);
    app.get("/", (req, res) => {
      res.send("LocalChefBazaar Server is running!");
    });

    // app.listen(port, () => {
    //   console.log(`Server is running on port ${port}`);
    // });
  } catch (err) {
    console.error("MongoDB connection error:", err);
    process.exit(1);
  }
}

run();
module.exports = app;
