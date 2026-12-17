// local-chef-server/controllers/payment.controller.js
const stripe = require("stripe")(process.env.STRIPE_SECRET_KEY);

module.exports = (getDb, sessions = stripe.checkout.sessions) => {
  async function ownedOrder(id, user) {
    const { orders, ObjectId } = getDb();
    if (typeof id !== "string" || !ObjectId.isValid(id)) return null;
    return orders.findOne({ _id: new ObjectId(id), userUid: user.uid, userEmail: user.email });
  }

  const createCheckoutSession = async (req, res) => {
    const order = await ownedOrder(req.body?.order?._id, req.user);
    if (!order) return res.sendStatus(404);
    if (order.payment?.status !== "unpaid" || order.status === "cancelled") {
      return res.sendStatus(409);
    }

    try {
      const session = await sessions.create({
        payment_method_types: ["card"],
        customer_email: req.user.email,
        line_items: [
          {
            price_data: {
              currency: "usd",
              product_data: {
                name: order.mealName,
                images: order.mealImage ? [order.mealImage] : [],
                description: `Chef: ${order.chefName || "Local Chef"}`,
              },
              unit_amount: Math.round(order.totalPrice * 100),
            },
            quantity: 1,
          },
        ],
        mode: "payment",
        success_url: `${process.env.CLIENT_URL}/dashboard/payment-success?orderId=${order._id}&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${process.env.CLIENT_URL}/dashboard/my-orders?canceled=true`,
        metadata: {
          orderId: String(order._id),
          userUid: req.user.uid,
        },
      });

      res.send({ url: session.url });
    } catch (error) {
      console.error("Stripe Session Error:", error.message);
      res.status(500).send({ error: "Failed to create checkout session" });
    }
  };

  const updateOrderPaymentStatus = async (req, res) => {
    const { orderId, transactionId } = req.body || {};
    const order = await ownedOrder(orderId, req.user);
    if (!order) return res.sendStatus(404);
    if (typeof transactionId !== "string" || !/^cs_[a-zA-Z0-9_]+$/.test(transactionId)) {
      return res.sendStatus(400);
    }

    try {
      const session = await sessions.retrieve(transactionId);
      if (session.payment_status !== "paid" || session.metadata?.orderId !== orderId ||
          session.metadata?.userUid !== req.user.uid || session.currency !== "usd" ||
          session.amount_total !== Math.round(order.totalPrice * 100)) {
        return res.sendStatus(403);
      }
      const result = await getDb().orders.updateOne(
        { _id: order._id, userUid: req.user.uid, status: { $ne: "cancelled" },
          $or: [{ "payment.status": "unpaid" }, { "payment.transactionId": transactionId }] },
        { $set: { "payment.status": "paid", "payment.transactionId": transactionId,
          paidAt: new Date(session.created * 1000) } }
      );

      if (result.matchedCount > 0) {
        res.send({ message: "Order updated successfully", success: true });
      } else {
        res.status(404).send({ message: "Order not found or already paid" });
      }
    } catch (error) {
      console.error("Payment verification failed", error.name);
      res.status(500).send({ message: "Failed to update order status" });
    }
  };

  return { createCheckoutSession, updateOrderPaymentStatus };
};
