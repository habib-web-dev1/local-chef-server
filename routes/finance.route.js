const express = require("express");
const users = require("../controllers/users.controller");

// Calculate in cents. Legacy orders without a rate never incur retroactive fees.
function entry(order) {
  const gross = Math.round((Number(order.totalPrice) || 0) * 100);
  const delivery = Math.round((Number(order.deliveryFee) || 0) * 100);
  const earned = order.status === "delivered" && order.payment?.status === "paid";
  const bps = order.commissionBps ?? 0;
  const fee = earned ? Math.round(Math.max(0, gross - delivery) * bps / 10000) : 0;
  return {
    id: order._id, date: order.createdAt, kitchen: order.chefName || "Local chef",
    meal: order.mealName, stage: order.status, payment: order.payment?.status || "unknown",
    method: order.payment?.method === "cod" ? "cod" : order.payment?.method === "stripe" ? "stripe" : "legacy",
    gross, delivery, earned, bps, fee, net: earned ? gross - fee : 0,
    settledAt: order.commissionSettlement?.at,
    credit: order.payment?.status === "refunded" ? order.commissionSettlement?.cents || 0 : 0,
  };
}

module.exports = ({ verifyToken, getDb }) => {
  const router = express.Router();
  const { verifyAdmin, verifyChef } = users(getDb);
  router.use(verifyToken, (_req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    next();
  });
  const report = admin => async (req, res) => {
    const { finance, orders } = getDb();
    const filter = admin ? {} : { $or: [
      { chefUid: req.user.uid }, { chefUid: null, chefEmail: req.user.email },
    ] };
    const rate = await finance.findOne({ _id: "rate" });
    const rows = await orders.find(filter, { projection: {
      createdAt: 1, chefName: 1, mealName: 1, totalPrice: 1, deliveryFee: 1, status: 1,
      commissionBps: 1, "commissionSettlement.at": 1, "commissionSettlement.cents": 1, "payment.method": 1, "payment.status": 1,
    } }).sort({ createdAt: -1 }).toArray();
    res.send({ bps: rate?.bps ?? 0, rows: rows.map(entry) });
  };
  router.get("/earnings", verifyChef, report(false));
  router.get("/admin", verifyAdmin, report(true));
  router.patch("/rate", verifyAdmin, async (req, res) => {
    const bps = req.body?.bps;
    if (!Number.isInteger(bps) || bps < 0 || bps > 10000) return res.sendStatus(400);
    const actor = { by: req.user.uid, at: new Date(), bps };
    await getDb().finance.updateOne({ _id: "rate" }, {
      $set: actor, $push: { history: actor },
    }, { upsert: true });
    res.send({ bps });
  });

  // Records an offline remittance only. No transfer or charge is created.
  router.patch("/settle/:id", verifyAdmin, async (req, res) => {
    const { orders, ObjectId } = getDb();
    if (!ObjectId.isValid(req.params.id)) return res.sendStatus(400);
    const filter = { _id: new ObjectId(req.params.id), status: "delivered",
      "payment.method": "cod", "payment.status": "paid", commissionSettlement: null };
    const order = await orders.findOne(filter);
    const cents = order && entry(order).fee;
    if (!cents || cents !== req.body?.cents) return res.sendStatus(409);
    const result = await orders.updateOne(filter, { $set: {
      commissionSettlement: { by: req.user.uid, cents, at: new Date() },
    } });
    res.sendStatus(result.modifiedCount ? 200 : 409);
  });
  return router;
};
module.exports.entry = entry;
