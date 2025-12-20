const stripe = require("stripe")(process.env.STRIPE_SECRET_KEY);
module.exports = (getDb) => {
  const placeOrder = async (req, res) => {
    const db = getDb();
    const {
      meals: mealsCollection,
      users: usersCollection,
      orders: ordersCollection,
      ObjectId,
    } = db;

    const { mealId, quantity, shippingAddress } = req.body;
    const userUid = req.user.uid;
    const userEmail = req.user.email;

    if (!ObjectId.isValid(mealId))
      return res.status(400).send({ message: "Invalid Meal ID" });
    try {
      const meal = await mealsCollection.findOne({ _id: new ObjectId(mealId) });
      if (!meal) return res.status(404).send({ message: "Meal not found" });

      if (!meal.chef || !meal.chef.uid) {
        console.error("DEBUG: Meal is missing chef info:", meal);
        return res.status(400).send({
          message: "This meal has incomplete chef data and cannot be ordered.",
        });
      }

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

      if (!user.uid && userUid) {
        await usersCollection.updateOne(
          { _id: user._id },
          { $set: { uid: userUid } }
        );
      }

      const totalPrice = meal.price * quantity;
      const newOrder = {
        userUid: userUid,
        userName: user.displayName || user.name,
        userEmail: user.email,
        mealId: mealId,
        mealName: meal.foodName,
        mealImage: meal.foodImage,
        chefUid: meal.chef.uid,
        chefEmail: meal.chef.email,
        chefName: meal.chef.name,
        quantity,
        totalPrice,
        shippingAddress,
        status: "pending",
        payment: { status: "unpaid", transactionId: null },
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      const result = await ordersCollection.insertOne(newOrder);
      res.status(201).send({
        message: "Order created successfully. Proceed to payment.",
        order: { _id: result.insertedId, ...newOrder },
      });
    } catch (error) {
      console.error("Error placing order:", error);
      res.status(500).send({ message: "Failed to place order" });
    }
  };

  const getMyOrders = async (req, res) => {
    const db = getDb();
    try {
      const email = req.user.email;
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

  const getChefOrderRequests = async (req, res) => {
    const db = getDb();
    const ordersCollection = db.orders;
    try {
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

      console.log(`Found ${requests.length} orders for chef: ${chefEmail}`);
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
    const userUid = req.user.uid;

    try {
      const query = {
        _id: new ObjectId(orderId),
        userUid: userUid,
        status: "pending",
      };

      const updateDoc = {
        $set: { status: "cancelled", updatedAt: new Date() },
      };

      const result = await ordersCollection.updateOne(query, updateDoc);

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

  const updateOrderStatus = async (req, res) => {
    const db = getDb();
    const ordersCollection = db.orders;
    const { ObjectId } = db;
    const { status } = req.body;
    const orderId = req.params.id;
    try {
      const query = { _id: new ObjectId(orderId) };
      const order = await ordersCollection.findOne(query);

      if (!order) {
        return res.status(404).send({ message: "Order not found" });
      }

      if (
        order.chefUid !== req.user.uid &&
        order.chefEmail !== req.user.email
      ) {
        return res
          .status(403)
          .send({ message: "Forbidden: This is not your order request" });
      }

      const updateDoc = {
        $set: {
          status: status,
          updatedAt: new Date(),
        },
      };

      const result = await ordersCollection.updateOne(query, updateDoc);

      if (result.modifiedCount > 0) {
        res.send({
          success: true,
          message: `Order marked as ${status}`,
          status,
        });
      } else {
        res.status(400).send({ message: "No changes made to the order" });
      }
    } catch (error) {
      res.status(500).send({ message: "Failed to update order status" });
    }
  };

  return {
    placeOrder,
    getMyOrders,
    getChefOrderRequests,
    updateOrderStatus,
    cancelOrder,
  };
};
