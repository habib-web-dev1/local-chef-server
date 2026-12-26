const test = require("node:test");
const assert = require("node:assert/strict");
const { MongoClient, ObjectId } = require("mongodb");
const { recommend, picks, trending } = require("./controllers/picks");

const menu = ["Soup","Noodles","Rice","Salad","Cake","Toast"].map((foodName,i) => ({
  _id: new ObjectId(), foodName, status: "available", stock: i === 4 ? 0 : 5,
  category: i % 2 ? "lunch" : "dinner", price: 12, ingredients: ["saffron", i ? "onion" : "salt"],
  chef: { uid: "private" + i, name: "Ari" }, cuisine: "Local", dietaryPreferences: ["Vegetarian"],
}));
const keys = menu.map(m => String(m._id));

test("personal ranking weighs favorites and orders above views, skipping sold-out and known meals", () => {
  assert.deepEqual(recommend(menu, [], [], []), []);
  for (const [saved, ordered] of [[[keys[1]], []], [[], [keys[1]]]]) {
    const ranked = recommend(menu, [keys[0]], saved, ordered).map(String);
    assert.deepEqual(ranked, [keys[3], keys[5], keys[2]]);
  }
});

test("invalid or oversized view history is rejected before querying", async () => {
  for (const views of [null, [{}], Array(13).fill(keys[0])]) {
    await picks(() => ({}))({ body: { views } }, { set() {}, sendStatus(code) { assert.equal(code,400); } });
  }
});

test("real Mongo search, isolated picks, and rolling activity rankings", { skip: !process.env.TEST_PICKS_DB }, async t => {
  require("dotenv").config({ quiet: true });
  const client = new MongoClient(process.env.DATABASE_URI);
  const raw = client.db("qa_picks_" + new ObjectId());
  t.after(async () => { try { await raw.dropDatabase(); } finally { await client.close(); } });
  const db = Object.fromEntries(["orders", "meals", "reviews", "favorites"].map(k => [k, raw.collection(k)]));
  await db.meals.insertMany(menu);
  const createdAt = new Date();
  const user = { uid: "test", email: "qa@example.com" };
  const order = { userUid: user.uid, status: "delivered", createdAt };
  await db.orders.insertMany([
    { ...order, items: [{ mealId: keys[0] }, { mealId: keys[4] }] },
    { ...order, status: "cancelled", mealId: keys[2] },
    { ...order, mealId: keys[5], createdAt: new Date(0) },
  ]);
  await db.reviews.insertMany([{ foodId: keys[3], rating: 5, createdAt },
    { mealId: keys[2], hidden: true, rating: 5, createdAt }]);
  await db.favorites.insertOne({ userUid: "other", userEmail: user.email, mealId: keys[1], createdAt });
  assert.deepEqual((await trending(db)).map(m => String(m._id)), [keys[0], keys[3], keys[1]]);
  const res = { set() {}, send(data) { this.data = data; } };
  await picks(() => db)({ user, body: { views: [keys[2], keys[2]] } }, res);
  assert.equal(res.data.recent.length, 1);
  assert.equal(res.data.recent[0].chef.uid, undefined);
  assert.deepEqual(res.data.picks.map(m => String(m._id)).sort(), [keys[1],keys[3]]);
  const get = require("./controllers/meals.controller")(() => db).getAllMeals;
  await get({ query: { search: "ari dinner saffron", exclude: "onion", diet: "Vegetarian", facets: "1" } }, res);
  assert.deepEqual(res.data.meals.map(m => m.foodName), ["Soup"]);
  assert.deepEqual(res.data.diets, ["Vegetarian"]);
  await get({ query: { search: ".*" } }, res);
  assert.equal(res.data.totalItems, 0);
});
