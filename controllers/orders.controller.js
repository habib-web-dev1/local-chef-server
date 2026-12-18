const { orderAmounts } = require("../meal-options");
const { reserve, cancel } = require("../inventory");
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

    const { mealId, quantity, shippingAddress } = req.body;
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
        console.error("DEBUG: Meal is missing chef info:", meal);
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
      const amounts = orderAmounts(meal, quantity);
      if (req.body.expectedTotal !== undefined && req.body.expectedTotal !== amounts.totalPrice) {
        return res.status(409).send({ message: "Price changed. Review your updated total before ordering." });
      }

      const newOrder = {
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
        shippingAddress,
        status: "pending",
        payment: { status: "unpaid", transactionId: null },
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      const result = await reserve(db, meal, newOrder);
      if (!result) return res.status(409).send({ message: "Stock or pricing changed. Review the meal and try again." });
      res.status(201).send({
        message: "Order created successfully. Proceed to payment.",
        order: { _id: result.insertedId, ...newOrder },
      });
    } catch (error) {
      if (error instanceof RangeError) return res.status(400).send({ message: error.message });
      console.error("Error placing order:", error);
      res.status(500).send({ message: "Failed to place order" });
    }
  };

  // GET /api/orders/my-orders - Get user's order history (Requires verifyToken)
  const getMyOrders = async (req, res) => {
    const db = getDb();
    try {
      // req.user comes from your verifyToken middleware
      const email = req.user.email;

      // Filter strictly by the logged-in user's email
      const query = { userEmail: email };

      const orders = await db.orders
        .find(query)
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
          chefEmail: chefEmail,
          status: {
            $in: [
              "pending",
              "accepted",
              "processing",
              "delivered",
              "cancelled",
            ],
          },
        })
        .sort({ createdAt: -1 })
        .toArray();

      res.send(requests);
    } catch (error) {
      res.status(500).send({ message: "Failed to fetch order requests" });
    }
  };

  const cancelOrder = async (req, res) => {
    const db = getDb();
    const ordersCollection = db.orders;
    const { ObjectId } = db;
    const orderId = req.params.id;
    const userUid = req.user.uid; // From verifyToken

    try {
      const query = {
        _id: new ObjectId(orderId),
        userUid: userUid,
        status: "pending",
        "payment.status": { $ne: "paid" },
      };

      const updateDoc = {
        $set: { status: "cancelled", updatedAt: new Date() },
      };

      const result = await cancel(db, query, updateDoc);

      if (result.modifiedCount > 0) {
        res.send({ success: true, message: "Order cancelled successfully" });
      } else {
        res.status(400).send({
          message: "Order cannot be cancelled (maybe it is already processing)",
        });
      }
    } catch (error) {
      res.status(500).send({ message: "Internal server error" });
    }
  };
  // PATCH /api/orders/:id/status - Update order status (Requires verifyChef)
  const updateOrderStatus = async (req, res) => {
    const db = getDb();
    const ordersCollection = db.orders;
    const { ObjectId } = db;
    const { status } = req.body;
    const orderId = req.params.id;

    try {
      // 1. Find the order to verify ownership
      const query = { _id: new ObjectId(orderId) };
      const order = await ordersCollection.findOne(query);

      if (!order) {
        return res.status(404).send({ message: "Order not found" });
      }

      // 2. Security: Ensure the logged-in chef owns this order
      // Check against both UID and Email for maximum compatibility
      if (
        order.chefUid !== req.user.uid &&
        order.chefEmail !== req.user.email
      ) {
        return res
          .status(403)
          .send({ message: "Forbidden: This is not your order request" });
      }

      const allowed = order.status === "pending"
        ? ["accepted", "cancelled"]
        : ["accepted", "processing"].includes(order.status) ? ["delivered"] : [];
      if (!allowed.includes(status)) {
        return res.status(409).send({ message: "This order is no longer eligible for that action." });
      }
      query.status = order.status;
      if (status === "cancelled") query["payment.status"] = { $ne: "paid" };

      const updateDoc = {
        $set: {
          status: status,
          updatedAt: new Date(),
        },
      };

      const result = status === "cancelled" ? await cancel(db, query, updateDoc)
        : await ordersCollection.updateOne(query, updateDoc);

      if (result.modifiedCount > 0) {
        res.send({
          success: true,
          message: `Order marked as ${status}`,
          status,
        });
      } else {
        res.status(409).send({ message: "Order changed or already paid. Refresh and try again." });
      }
    } catch (error) {
      res.status(500).send({ message: "Failed to update order status" });
    }
  };
  // const createPaymentIntent = async (req, res) => {
  //   const { price } = req.body;
  //   const amount = Math.round(price * 100); // Stripe works in cents

  //   try {
  //     const paymentIntent = await stripe.paymentIntents.create({
  //       amount: amount,
  //       currency: "usd",
  //       payment_method_types: ["card"],
  //     });

  //     res.send({
  //       clientSecret: paymentIntent.client_secret,
  //     });
  //   } catch (error) {
  //     res.status(500).send({ message: error.message });
  //   }
  // };
  // const updatePaymentSuccess = async (req, res) => {
  //   const { transactionId } = req.body;
  //   const result = await db.orders.updateOne(
  //     { _id: new ObjectId(req.params.id) },
  //     {
  //       $set: {
  //         "payment.status": "paid",
  //         "payment.transactionId": transactionId,
  //       },
  //     }
  //   );
  //   res.send(result);
  // };
  // const createCheckoutSession = async (req, res) => {
  //   const { orderId, mealName, mealImage, price } = req.body;

  //   try {
  //     const session = await stripe.checkout.sessions.create({
  //       payment_method_types: ["card"],
  //       line_items: [
  //         {
  //           price_data: {
  //             currency: "usd",
  //             product_data: {
  //               name: mealName,
  //               images: [mealImage],
  //             },
  //             unit_amount: Math.round(price * 100), // Stripe expects cents
  //           },
  //           quantity: 1,
  //         },
  //       ],
  //       mode: "payment",
  //       // These URLs tell Stripe where to send the user back after they pay
  //       success_url: `${process.env.CLIENT_URL}/dashboard/payment-success?session_id={CHECKOUT_SESSION_ID}&orderId=${orderId}`,
  //       cancel_url: `${process.env.CLIENT_URL}/dashboard/my-orders`,
  //     });

  //     res.send({ url: session.url });
  //   } catch (error) {
  //     res.status(500).send({ message: error.message });
  //   }
  // };
  return {
    placeOrder,
    getMyOrders,
    getChefOrderRequests,
    updateOrderStatus,
    cancelOrder,
  };
};
