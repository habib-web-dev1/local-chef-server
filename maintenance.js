const { change, refundOrder } = require("./fulfillment");
const { cancel } = require("./inventory");

async function releaseAbandoned(db, now = Date.now()) {
  // Stripe owns the expiry once checkout opens. Never sweep legacy orders.
  const filter = { trackingVersion: 1, status: "pending", "payment.status": "unpaid",
    "payment.checkoutSessionId": null, createdAt: { $lte: new Date(now - 86400000) } };
  const stale = await db.orders.find(filter, { projection: { _id: 1 } }).limit(100).toArray();
  let released = 0;
  for (const { _id } of stale) {
    const result = await cancel(db, { ...filter, _id },
      change("cancelled", { status: "cancelled", cancellationReason: "Payment not started within 24 hours" }));
    released += result.modifiedCount;
  }
  return released;
}

function maintenance(getDb) {
  return async (req, res) => {
    res.set("Cache-Control", "no-store");
    const secret = process.env.CRON_SECRET?.trim();
    if (!secret || req.headers.authorization !== "Bearer " + secret) return res.sendStatus(401);
    const db = getDb();
    const released = await releaseAbandoned(db);
    const stripe = require("stripe")(process.env.STRIPE_SECRET_KEY);
    await require("./recovery").sweep(db, stripe.checkout.sessions, 50);
    const pending = await db.orders.find({ $or: [{status:"cancelled"},{status:"delivered","dispute.state":"approved","payment.method":{$ne:"cod"}}], "payment.status": "refund_pending" })
      .sort({ updatedAt: 1 }).limit(25).toArray();
    let errors = 0;
    for (const order of pending) {
      try {
        await refundOrder(db, stripe, order);
      } catch (error) {
        console.error("Refund reconciliation failed", error.name);
        errors++;
      }
    }
    res.status(errors ? 503 : 200).json({ released, checked: pending.length, errors });
  };
}

module.exports = { maintenance, releaseAbandoned };
