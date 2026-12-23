const { cancel } = require("./inventory");
const { change, settle } = require("./fulfillment");

async function reconcile(db, order, sessions) {
  if (order.payment?.status === "paid") return "paid";
  if (order.status !== "pending" || order.payment?.status !== "unpaid") return order.status;
  const id = order.payment.checkoutSessionId;
  if (id) {
    const session = await sessions.retrieve(id);
    if (session.payment_status === "paid") {
      if (!await settle(db, order, session)) throw new Error("Payment mismatch");
      return "paid";
    }
    if (session.status !== "expired") return session.status;
  } else if (!order.holdUntil || new Date(order.holdUntil).getTime() > Date.now()) {
    return "unpaid";
  }
  if (order.trackingVersion !== 1) return "unpaid";
  const result = await cancel(db, { _id: order._id, status: "pending", "payment.status": "unpaid",
    "payment.checkoutSessionId": id || null },
    change("cancelled", { status: "cancelled", cancellationReason: "Checkout expired" }));
  return result.modifiedCount ? "cancelled" : "refresh";
}

// An expiry date is a signal to verify a Stripe session, never proof of nonpayment.
async function sweep(db, sessions, limit = 8) {
  const rows = await db.orders.find({
    trackingVersion: 1, status: "pending", "payment.status": "unpaid", holdUntil: { $lte: new Date() },
    $or: [{ checkoutId: null }, { cartRequest: { $exists: true } }],
  }).sort({ holdUntil: 1 }).limit(limit).toArray();
  for (const order of rows) {
    try { await reconcile(db, order, sessions); }
    catch (error) { console.error("Reservation verification failed", error.name); }
  }
}

function onActivity(db, sessions) {
  let nextCheck = 0;
  return async (_req, _res, next) => {
    if (Date.now() >= nextCheck) {
      nextCheck = Date.now() + 60000;
      try { await sweep(db, sessions); }
      catch (error) { console.error("Reservation cleanup failed", error.name); }
    }
    next();
  };
}

module.exports = { reconcile, sweep, onActivity };
