const { settle, recordRefund, change } = require("./fulfillment");
const { cancel } = require("./inventory");

module.exports = (getDb, stripe = require("stripe")(process.env.STRIPE_SECRET_KEY)) => async (req, res) => {
  const secret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
  if (!secret) return res.sendStatus(503);
  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, req.headers["stripe-signature"], secret);
  } catch {
    return res.sendStatus(400);
  }
  const db = getDb();
  const obj = event.data.object;
  try {
    if (["refund.created", "refund.updated", "refund.failed"].includes(event.type)) {
      await recordRefund(db, obj);
    } else if (["checkout.session.completed", "checkout.session.async_payment_succeeded",
      "checkout.session.expired"].includes(event.type)) {
      const id = obj.metadata?.orderId;
      if (!id || !db.ObjectId.isValid(id) || !obj.metadata.userUid) return res.sendStatus(200);
      const filter = { _id: new db.ObjectId(id), userUid: obj.metadata.userUid,
        "payment.checkoutSessionId": obj.id };
      const order = await db.orders.findOne(filter);
      if (order && event.type === "checkout.session.expired" && order.trackingVersion === 1) {
        await cancel(db, { ...filter, status: "pending", "payment.status": "unpaid" },
          change("cancelled", { status: "cancelled", cancellationReason: "Checkout expired" }));
      } else if (order && obj.payment_status === "paid" && order.payment.status === "unpaid") {
        if (!await settle(db, order, obj)) return res.sendStatus(409);
      }
    }
    res.sendStatus(200);
  } catch (error) {
    console.error("Stripe delivery failed", event.type, error.name);
    res.sendStatus(500);
  }
};
