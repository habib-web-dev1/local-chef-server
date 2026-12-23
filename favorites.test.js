const test = require("node:test");
const assert = require("node:assert/strict");
const { ObjectId } = require("mongodb");
const controller = require("./controllers/favorites.controller");

test("save, list and remove share UID ownership and legacy email fallback", async () => {
  const user = { uid: "customer", email: "qa@example.com" };
  const mealId = String(new ObjectId());
  const owner = { $or: [{ userUid: user.uid }, { userUid: null, userEmail: user.email }] };
  const filter = { ...owner, mealId: { $in: [mealId, new ObjectId(mealId)] } };
  const favorites = {
    updateOne(query, update) {
      assert.deepEqual(query, filter);
      assert.equal(update.$setOnInsert.userUid, user.uid);
      return { upsertedCount: 1 };
    },
    aggregate([stage]) {
      assert.deepEqual(stage.$match, owner);
      return { toArray: () => [] };
    },
    deleteMany(query) { assert.deepEqual(query, filter); },
  };
  const api = controller(() => ({ favorites, meals: { findOne: () => ({ foodName: "Soup" }) } }));
  const res = { status(code) { assert.equal(code, 201); return this; }, send() {} };
  await api.addFavorite({ user, body: { mealId } }, res);
  await api.getFavorites({ user }, res);
  await api.removeFavorite({ user, params: { mealId } }, res);
});

test("invalid meal identifiers cannot change favorites", async () => {
  const api = controller(() => ({}));
  const res = { sendStatus: code => assert.equal(code, 400) };
  await api.addFavorite({ body: { mealId: {} } }, res);
  await api.removeFavorite({ params: { mealId: "bad" } }, res);
});
