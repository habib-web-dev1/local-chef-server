const test = require("node:test");
const assert = require("node:assert/strict");
const { ObjectId } = require("mongodb");
const { handler, storefronts } = require("./storefronts");
const chefs = ["a", "b"].map(uid => ({ uid, _id: new ObjectId(), displayName: "Same name",
  address: "Secret", email: "Secret", chefDetails: { bio: "Chef bio", phone: "Secret" } }));
const dishes = [2, 0, null].map((stock, i) => ({ stock, _id: new ObjectId(),
  status: "available", price: 4, chef: { uid: i === 2 ? "b" : "a", email: "Secret" }, foodName: "Dish " + i }));
const feedback = [
  { foodId: String(dishes[0]._id), rating: "5", reviewerEmail: "Secret", reviewerName: "Guest" },
  { mealId: dishes[0]._id, rating: 4, reviewerName: "private@example.org" },
  { foodId: dishes[1]._id, rating: 1 },
  { foodId: dishes[2]._id, rating: 9 },
];
const collection = rows => ({ find() { return { sort() { return this; }, toArray: async () => rows }; } });
const db = { users: { find(filter) {
  assert.equal(filter.status, "active");
  assert.equal(filter.role, "chef");
  return collection(chefs.filter(c => !filter._id || c._id.equals(filter._id))).find();
} }, meals: collection(dishes), reviews: collection(feedback) };

test("duplicate names keep separate menus, sold-out dishes retain reviews, no personal fields", async () => {
  const [a, b] = await storefronts(db);
  assert.equal(a.rating, 3.3);
  assert.equal(a.totalMeals, 1);
  assert.equal(b.rating, 0);
  assert.equal(b.totalMeals, 1);
  const [profile] = await storefronts(db, String(a._id));
  assert.equal(profile.bio, "Chef bio");
  assert.deepEqual(profile.menu.map(d => d.foodName), ["Dish 0"]);
  assert.equal(profile.menu[0].rating, 4.5);
  assert.equal(profile.reviews.length, 3);
  assert.doesNotMatch(JSON.stringify(profile), /Secret|private@|reviewerEmail|uid|address/);
});

test("invalid and missing chef profiles return 404", async () => {
  for (const id of ["bad-id", String(new ObjectId())]) {
    let code;
    await handler(() => db)({ params: { id } }, { sendStatus(value) { code = value; } });
    assert.equal(code, 404);
  }
});
