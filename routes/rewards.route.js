const express = require("express");
const { ObjectId } = require("mongodb");
const { quote, validate } = require("../cart");
const { normalize, wallet, price, codePattern } = require("../rewards");

module.exports = ({ getDb, verifyToken }) => {
  const router = express.Router();
  const { verifyAdmin } = require("../controllers/users.controller")(getDb);
  router.use(verifyToken, (_req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    next();
  });
  const offers = (db, filter) => db.coupons.find(filter, {
    projection: { active: 1, expiresAt: 1, percent: 1, minCents: 1 },
  }).sort({ expiresAt: -1 }).toArray();

  router.get("/", async (req, res) => {
    const db = getDb();
    const state = await wallet(db, req.user, "cod");
    const coupons = await offers(db, { active: true, expiresAt: { $gt: new Date() } });
    res.send({ ...state, coupons });
  });
  router.post("/quote", async (req, res) => {
    try {
      const { items, paymentMethod, rewards } = req.body || {};
      validate(items);
      if (!["cod", "stripe"].includes(paymentMethod)) return res.sendStatus(400);
      const db = getDb();
      const meals = await db.meals.find({ _id: { $in: items.map(i => new ObjectId(i.mealId)) } }).toArray();
      const { groups } = quote(items, meals);
      const result = await price(db, req.user, groups, paymentMethod, normalize(rewards));
      res.send(result);
    } catch (error) {
      if (error instanceof RangeError) return res.status(400).send({ message: error.message });
      throw error;
    }
  });
  router.get("/coupons", verifyAdmin, async (_req, res) => res.send(await offers(getDb(), {})));
  router.post("/coupons", verifyAdmin, async (req, res) => {
    const { code, percent, minCents, expiresAt } = req.body || {};
    const end = new Date(expiresAt);
    if (typeof code !== "string" || !codePattern.test(code) ||
        !Number.isInteger(percent) || percent < 1 || percent > 50 ||
        !Number.isSafeInteger(minCents) || minCents < 0 || minCents > 99999999 ||
        typeof expiresAt !== "string" || !(end > new Date())) {
      return res.status(400).send({ message: "Enter a valid code, 1–50% discount, minimum and future expiry." });
    }
    try {
      await getDb().coupons.insertOne({ _id: code, percent, minCents, expiresAt: end,
        active: true, createdAt: new Date(), createdBy: req.user.uid });
      res.sendStatus(201);
    } catch (error) {
      if (error.code === 11000) return res.status(409).send({ message: "That code already exists." });
      throw error;
    }
  });
  router.patch("/coupons/:code", verifyAdmin, async (req, res) => {
    if (typeof req.body?.active !== "boolean") return res.sendStatus(400);
    const result = await getDb().coupons.updateOne({ _id: req.params.code, expiresAt: { $gt: new Date() } },
      { $set: { active: req.body.active, updatedAt: new Date(), updatedBy: req.user.uid } });
    res.sendStatus(result.matchedCount ? 200 : 409);
  });
  return router;
};
