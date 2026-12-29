// local-chef-server/index.js (CORRECTED & FINAL STRUCTURE)

const express = require("express");
const cors = require("cors");
// Import native MongoDB Driver essentials
const { MongoClient, ServerApiVersion, ObjectId } = require("mongodb");
const cookieParser = require("cookie-parser");
const { initializeApp } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { authentication } = require("./auth");
require("dotenv").config();

const port = process.env.PORT || 5000;
const uri = process.env.DATABASE_URI;
const app = express();
const { operations, protect, handleError } = require("./operations");
app.disable("x-powered-by");
app.use(protect);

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
      client,
      users: db.collection("users"),
      meals: db.collection("meals"),
      orders: db.collection("orders"),
      reviews: db.collection("reviews"),
      favorites: db.collection("favorites"),
      requests: db.collection("requests"),
      threads: db.collection("threads"),
      messages: db.collection("messages"),
      pushDevices: db.collection("pushDevices"),
      coupons: db.collection("coupons"),
      rewardAccounts: db.collection("rewardAccounts"),
      finance: db.collection("finance"),
      carts: db.collection("carts"),
      addressBooks: db.collection("addressBooks"),
      notifications: db.collection("notifications"),
      ObjectId: ObjectId, // Expose ObjectId utility
    };

    collections.verifications = db.collection("chefVerifications");
    collections.verificationExpiry = collections.verifications.createIndex({purgeAt:1},{expireAfterSeconds:0})
      .catch(error=>{console.error("Verification expiry index unavailable",error.code);return false;});
    collections.verifications.createIndex({id:1},{unique:true})
      .catch(error=>console.error("Verification index unavailable",error.code));
    collections.kitchens = db.collection("kitchens");
    collections.orders.createIndex({chefUid:1,"delivery.scheduledFor":1,status:1}).catch(error=>console.error("Schedule index unavailable",error.code));
    collections.uploadUsage = db.collection("uploadUsage");
    collections.errorCounts = db.collection("errorCounts");
    const getDb = () => collections;
    collections.notifications.createIndex({ uid: 1, dismissed: 1, createdAt: -1, _id: -1 })
      .catch(err => console.error("Inbox index unavailable", err.code));
    app.post("/payment/webhook", express.raw({ type: "application/json" }), require("./webhook")(getDb));
    app.get("/maintenance/orders", require("./maintenance").maintenance(getDb));
    app.use("/reviews", express.json({ limit: "1700kb" }));
    app.use(express.json());
    const firebase = initializeApp({
      projectId: process.env.FIREBASE_PROJECT_ID || "local-chef-7aff6",
    });
    const auth = getAuth(firebase);
    const dependencies = {
      getDb,
      ...authentication(getDb, token => auth.verifyIdToken(token)),
    };
    const { updateMealRating } = require("./controllers/meals.controller")(getDb);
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


    app.use("/verification", require("./verification").routes(dependencies));
    app.use("/disputes", require("./disputes")(dependencies));
    app.use("/kitchens", require("./kitchens").routes(dependencies));
    operations(app, dependencies);
    app.post("/uploads/photo", ...require("./upload").upload(dependencies));
    app.use("/email", require("./routes/email.route")(db, process.env, fetch, collections));
    app.use("/inbox", require("./routes/inbox.route")(dependencies));
    app.use("/push", require("./push").routes(dependencies));
    app.get("/live", dependencies.verifyToken, require("./live")(getDb));
    collections.messages.createIndex({ author: 1, at: -1 })
      .catch(error => console.error("Message activity index unavailable", error.code));
    collections.threads.createIndex({ owner: 1, updatedAt: -1 })
      .catch(error => console.error("Inbox index unavailable", error.code));
    collections.threads.createIndex({ chef: 1, updatedAt: -1 }, { sparse: true })
      .catch(error => console.error("Kitchen inbox index unavailable", error.code));
    collections.messages.createIndex({ thread: 1, seq: 1 }, { unique: true })
      .catch(error => console.error("Conversation index unavailable", error.code));
    app.use("/rewards", require("./routes/rewards.route")(dependencies));
    app.use("/finance", require("./routes/finance.route")(dependencies));
    app.use("/cart", require("./routes/cart.route")(dependencies));
    app.use("/addresses", require("./routes/addresses.route")(dependencies));
    app.use("/notifications", require("./routes/notifications.route")(dependencies));
    app.use("/users", userRoutes);
    collections.rewardAccounts.createIndex({ code: 1 }, { unique: true })
      .catch(error => console.error("Referral index unavailable", error.code));
    collections.orders.createIndex({ "rewards.referral": 1 }, { sparse: true })
      .catch(error => console.error("Rewards index unavailable", error.code));
    collections.orders.createIndex({ holdUntil: 1 }, { sparse: true })
      .catch(error => console.error("Hold index unavailable", error.code));
    app.use(["/meals", "/orders"], require("./recovery").onActivity(collections,
      require("stripe")(process.env.STRIPE_SECRET_KEY).checkout.sessions));
    app.use("/meals", mealRoutes);
    app.use("/orders", orderRoutes);
    app.use("/reviews", reviewRoutes);
    app.use("/favorites", favoriteRoutes);
    app.use("/admin", adminRoutes);
    app.use("/payment", paymentRoutes); // --- Health Check Endpoint ---

    app.use(handleError);
  } catch (err) {
    console.error("Server startup failed", err.name, err.code);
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
