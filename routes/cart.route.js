const express = require("express");
const { ObjectId } = require("mongodb");
const { validate } = require("../cart");

function merge(current, incoming) {
  const items = current.map(item => ({ ...item }));
  const remaining = [];
  for (const { mealId, quantity } of incoming) {
    const existing = items.find(item => item.mealId === mealId);
    if (existing) {
      const added = Math.min(99 - existing.quantity, quantity);
      existing.quantity += added;
      if (added < quantity) remaining.push({ mealId, quantity: quantity - added });
    } else if (items.length < 20) items.push({ mealId, quantity });
    else remaining.push({ mealId, quantity });
  }
  return { items, remaining };
}

const validId = value => typeof value === "string" && /^[a-f0-9]{24}$/.test(value);
const view = cart => ({ items: cart.items, requestId: cart.requestId });
module.exports = ({ verifyToken, getDb }) => {
  const router = express.Router();
  router.use(verifyToken, (req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    next();
  });

  async function current(uid) {
    const carts = getDb().carts;
    const saved = await carts.findOne({ _id: uid });
    if (saved) return saved;
    return carts.findOneAndUpdate({ _id: uid },
      { $setOnInsert: { items: [], requestId: String(new ObjectId()) } },
      { upsert: true, returnDocument: "after" });
  }

  router.get("/", async (req, res) => res.send(view(await current(req.user.uid))));
  router.patch("/", async (req, res) => {
    const uid = req.user.uid;
    const { requestId, items, importId } = req.body || {};
    if (!validId(requestId) || !Array.isArray(items) || (importId !== undefined && !validId(importId))) return res.sendStatus(400);
    try {
      if (items.length || importId) validate(items);
    } catch (error) { return res.status(400).send({ message: error.message }); }
    const cart = await current(uid);
    // A browser can lose the response after a successful migration.
    const prior = cart.imports?.find(entry => entry.id === importId);
    if (prior) return res.send({ ...view(cart), remaining: prior.remaining });
    const conflict = () => res.status(409).send({ message: "Cart changed on another device. Check the updated quantities and try again." });
    if (requestId !== cart.requestId) return conflict();
    const clean = items.map(({ mealId, quantity }) => ({ mealId, quantity }));
    const merged = importId ? merge(cart.items, clean) : { items: clean };
    const update = { $set: { items: merged.items, requestId: String(new ObjectId()) } };
    if (importId) update.$push = { imports: { $each: [{ id: importId, remaining: merged.remaining }], $slice: -50 } };
    const saved = await getDb().carts.findOneAndUpdate({ _id: uid, requestId }, update, { returnDocument: "after" });
    if (!saved) return conflict();
    res.send({ ...view(saved), remaining: merged.remaining });
  });
  return router;
};
module.exports.merge = merge;
