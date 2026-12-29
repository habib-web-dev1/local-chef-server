const { shipping, validateDelivery } = require("../delivery");
const { checkoutEvent, orderEvent, notify } = require("../notifications");
const { placeCart } = require("../cart");
const { orderAmounts } = require("../meal-options");
const { nextStage, change, cancelPending, refundOrder } = require("../fulfillment");
const { reserve } = require("../inventory");
// local-chef-server/controllers/orders.controller.js (CORRECTED STRUCTURE)
const stripe = require("stripe")(process.env.STRIPE_SECRET_KEY);
module.exports = (getDb) => {
  // POST /api/orders - Place a new order (Requires verifyToken)
  const placeOrder = async (req, res) => {
    const db = getDb();
    const {
      meals: mealsCollection,
      users: usersCollection,
      orders: ordersCollection,
      ObjectId,
    } = db;

    if (req.body?.paymentMethod && !req.body.items) return res.sendStatus(400);
    if (req.body?.items !== undefined) {
      try {
        const order = await placeCart(db, req.dbUser, req.body);
        await checkoutEvent(db, order, "pending");
        return res.status(201).send({ order: { _id: order._id } });
      } catch (error) {
        if (error instanceof RangeError) return res.status(409).send({ message: error.message });
        return res.status(500).send({ message: "Check My Orders before retrying checkout." });
      }
    }
    const { mealId, quantity } = req.body;
    if (!Number.isSafeInteger(quantity) || quantity < 1) return res.sendStatus(400);
    const userUid = req.user.uid;
    const userEmail = req.user.email;

    if (!ObjectId.isValid(mealId))
      return res.status(400).send({ message: "Invalid Meal ID" });

    try {
      // 1. FIRST: Fetch the meal from the database 🎯
      const meal = await mealsCollection.findOne({ _id: new ObjectId(mealId) });
      if (!meal) return res.status(404).send({ message: "Meal not found" });

      // 2. SECOND: Now you can safely check meal.chef
      if (!meal.chef || !meal.chef.uid) {
        console.error("Incomplete chef profile");
        return res.status(400).send({
          message: "This meal has incomplete chef data and cannot be ordered.",
        });
      }

      // 3. THIRD: Find the user
      let user = await usersCollection.findOne({ uid: userUid });
      if (!user && userEmail) {
        user = await usersCollection.findOne({ email: userEmail });
      }
      if (user?.status === "fraud") {
        return res.status(403).send({
          success: false,
          message:
            "Your account has been flagged for fraud. You are restricted from placing orders.",
        });
      }
      if (!user) {
        return res.status(404).send({
          message:
            "User account not synced with database. Please log out and back in.",
        });
      }

      // 4. Sync UID if missing
      if (!user.uid && userUid) {
        await usersCollection.updateOne(
          { _id: user._id },
          { $set: { uid: userUid } }
        );
      }
      if ((meal.status && meal.status !== "available") || (meal.stock != null && meal.stock < quantity)) {
        return res.status(409).send({ message: "This quantity is no longer available." });
      }
      const destination = shipping(req.body);
      validateDelivery(destination, [meal]);
      const amounts = orderAmounts(meal, quantity);
      if (req.body.expectedTotal !== undefined && req.body.expectedTotal !== amounts.totalPrice) {
        return res.status(409).send({ message: "Price changed. Review your updated total before ordering." });
      }

      const newOrder = {
        holdUntil: new Date(Date.now() + 15 * 60000),
        trackingVersion: 1, history: [{ status: "pending", at: new Date() }],
        userUid: userUid, // 🎯 ADD THIS: Crucial for the getMyOrders query
        userName: user.displayName || user.name,
        userEmail: user.email,
        mealId: mealId,
        mealName: meal.foodName,
        mealImage: meal.foodImage,
        chefUid: meal.chef.uid,
        chefEmail: meal.chef.email,
        chefName: meal.chef.name,
        quantity,
        ...amounts,
        ...destination,
        status: "pending",
        commissionBps: (await db.finance?.findOne({ _id: "rate" }))?.bps ?? 0,
        payment: { method: "stripe", status: "unpaid", transactionId: null },
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      const result = await reserve(db, meal, newOrder);
      if (!result) return res.status(409).send({ message: "Stock or pricing changed. Review the meal and try again." });
      await checkoutEvent(db, { ...newOrder, _id: result.insertedId }, "pending");
      res.status(201).send({
        message: "Order created successfully. Proceed to payment.",
        order: { _id: result.insertedId, ...newOrder },
      });
    } catch (error) {
      if (error instanceof RangeError) return res.status(400).send({ message: error.message });
      console.error("Error placing order:", error.name);
      res.status(500).send({ message: "Failed to place order" });
    }
  };

  // GET /api/orders/my-orders - Get user's order history (Requires verifyToken)
  const getMyOrders = async (req, res) => {
    const db = getDb();
    try {
      const query = { $or: [{ userUid: req.user.uid }, { userUid: null, userEmail: req.user.email }] };

      const orders = await db.orders
        .find(query, { projection: { cartRequest: 0, disputeResolvedBy: 0, cashRefundRecordedBy: 0 } })
        .sort({ createdAt: -1 })
        .toArray();

      res.send(orders);
    } catch (error) {
      res.status(500).send({ message: "Error fetching your orders" });
    }
  };

  // GET /api/orders/chef-requests - Get chef's pending/processing orders (Requires verifyChef)
  const getChefOrderRequests = async (req, res) => {
    const db = getDb();
    const ordersCollection = db.orders;

    try {
      // 🎯 Use email from the verified token
      const chefEmail = req.user.email;

      const requests = await ordersCollection
        .find({
          $or: [{ chefUid: req.user.uid }, { chefUid: null, chefEmail }],
          status: {
            $in: [
              "pending",
              "accepted",
              "processing",
              "out_for_delivery",
              "delivered",
              "cancelled",
            ],
          },
        }, { projection: { cartRequest: 0, disputeResolvedBy: 0, cashRefundRecordedBy: 0, checkoutTotal: 0, "rewards.referral": 0 } })
        .sort({ createdAt: -1 })
        .toArray();

      res.send(requests);
    } catch (error) {
      res.status(500).send({ message: "Failed to fetch order requests" });
    }
  };

  function transition(chef) {
    return async (req, res) => {
      const db = getDb();
      if (!db.ObjectId.isValid(req.params.id)) return res.sendStatus(400);
      const status = chef ? req.body?.status : "cancelled";
      try {
        const order = await db.orders.findOne({ _id: new db.ObjectId(req.params.id) });
        if (!order) return res.sendStatus(404);
        const owner = chef
          ? (order.chefUid ? order.chefUid === req.user.uid : order.chefEmail === req.user.email)
          : order.userUid === req.user.uid && order.userEmail === req.user.email;
        if (!owner) return res.sendStatus(403);
        let changed = false;
        if (status === "cancelled" && order.status === "pending") {
          if (chef && order.checkoutCount > 1 && order.payment.status === "unpaid") return res.sendStatus(409);
          changed = await cancelPending(db, stripe, order, chef ? "Declined by chef" : "Cancelled by customer");
        } else if (status === "cancelled" && order.status === "cancelled" &&
            order.payment?.status === "refund_pending") {
          await refundOrder(db, stripe, order);
          changed = true;
        } else if (chef && status && nextStage[order.status] === status && ["paid", "cash_due"].includes(order.payment?.status)) {
          const collecting = order.payment.status === "cash_due" && status === "delivered";
          if (collecting && (req.body.cashCollected !== true || req.body.amount !== order.totalPrice)) {
            return res.status(409).send({ message: "Confirm the exact cash amount collected before delivery." });
          }
          const result = await db.orders.updateOne({
            _id: order._id, status: order.status, "payment.status": order.payment.status,
          }, change(status, collecting ? {
            status, "payment.status": "paid", paidAt: new Date(), "payment.collectedBy": req.user.uid,
          } : { status }));
          changed = result.modifiedCount > 0;
          if (changed) await notify(db, () => orderEvent(db, order, status));
        }
        if (!changed) return res.status(409).send({ message: "Check payment and refresh the order before trying again." });
        return res.send({ success: true, status });
      } catch (error) {
        console.error("Order transition failed", error.name);
        return res.status(503).send({ message: "Refresh the order and check its refund status before retrying." });
      }
    };
  }
  const cancelOrder = transition(false);
  const updateOrderStatus = transition(true);

  return {
    placeOrder,
    getMyOrders,
    getChefOrderRequests,
    updateOrderStatus,
    cancelOrder,
  };
};
