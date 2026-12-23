const { updatePayment, stripeLines } = require("../cart");
const { settle } = require("../fulfillment");
// local-chef-server/controllers/payment.controller.js
const stripe = require("stripe")(process.env.STRIPE_SECRET_KEY);

module.exports = (getDb, sessions = stripe.checkout.sessions) => {
  async function ownedOrder(id, user) {
    const { orders, ObjectId } = getDb();
    if (typeof id !== "string" || !ObjectId.isValid(id)) return null;
    return orders.findOne({ _id: new ObjectId(id), userUid: user.uid, userEmail: user.email });
  }

  const createCheckoutSession = async (req, res) => {
    let order = await ownedOrder(req.body?.orderId ?? req.body?.order?._id, req.user);
    if (order?.checkoutId) order = await ownedOrder(order.checkoutId, req.user);
    if (!order) return res.sendStatus(404);
    if (order.payment?.status !== "unpaid" || order.status === "cancelled") {
      return res.sendStatus(409);
    }

    try {
      const previous = order.payment.checkoutSessionId;
      if (previous) {
        const cached = await sessions.retrieve(previous);
        if (cached.status === "open") return res.send({ url: cached.url });
        if (cached.payment_status === "paid") {
          // Recover a completed payment if the customer closed the return page.
          const url = new URL("/dashboard/payment-success", process.env.CLIENT_URL);
          url.searchParams.set("orderId", String(order._id));
          url.searchParams.set("session_id", previous);
          return res.send({ url: url.href });
        }
        if (cached.status !== "expired") return res.sendStatus(409);
      }

      const total = Math.round(order.totalPrice * 100);
      const unit = Math.round(order.unitPrice * 100);
      const fee = Math.round((order.deliveryFee ?? 0) * 100);
      const itemized = Number.isSafeInteger(order.quantity) && order.quantity > 0 &&
        unit > 0 && fee >= 0 && unit * order.quantity + fee === total;
      const discount = itemized && order.discountPercent ? " (" + order.discountPercent + "% off)" : "";
      let cartLines;
      if (order.checkoutId) {
        const parts = await getDb().orders.find({ checkoutId: order.checkoutId, userUid: req.user.uid,
          status: "pending", "payment.status": "unpaid" }).sort({ _id: 1 }).toArray();
        cartLines = stripeLines(parts);
        if (parts.length !== order.checkoutCount ||
            cartLines.reduce((sum, line) => sum + line.price_data.unit_amount * line.quantity, 0)
              !== Math.round(order.checkoutTotal * 100)) return res.sendStatus(409);
      }
      const session = await sessions.create({
        payment_method_types: ["card"],
        customer_email: req.user.email,
        line_items: cartLines || [
          {
            price_data: {
              currency: "usd",
              product_data: {
                name: order.mealName + discount,
                images: order.mealImage ? [order.mealImage] : [],
                description: `Chef: ${order.chefName || "Local Chef"}`,
              },
              unit_amount: itemized ? unit : total,
            },
            quantity: itemized ? order.quantity : 1,
          },
          ...(itemized && fee ? [{
            price_data: { currency: "usd", product_data: { name: "Delivery fee" }, unit_amount: fee },
            quantity: 1,
          }] : []),
        ],
        mode: "payment",
        success_url: `${process.env.CLIENT_URL}/dashboard/payment-success?orderId=${order._id}&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${process.env.CLIENT_URL}/dashboard/my-orders?canceled=true`,
        metadata: {
          orderId: String(order._id),
          userUid: req.user.uid,
        },
      }, { idempotencyKey: "order-" + order._id + "-" + (previous || "initial") });

      const saved = await updatePayment(getDb(), order,
        { _id: order._id, userUid: req.user.uid, "payment.status": "unpaid",
          status: { $ne: "cancelled" },
          "payment.checkoutSessionId": { $in: [previous || null, session.id] } },
        { $set: { "payment.checkoutSessionId": session.id } }
      );
      if (!saved.matchedCount) {
        await sessions.expire(session.id);
        return res.sendStatus(409);
      }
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
      if (!await settle(getDb(), order, session)) return res.sendStatus(403);
      return res.send({ success: true });
    } catch (error) {
      console.error("Payment verification failed", error.name);
      res.status(500).send({ message: "Failed to update order status" });
    }
  };

  return { createCheckoutSession, updateOrderPaymentStatus };
};
