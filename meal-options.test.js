const test = require("node:test");
const assert = require("node:assert/strict");
const { ObjectId } = require("mongodb");
const { mealFields, orderAmounts } = require("./meal-options");
const { reserve, cancel } = require("./inventory");
const old = { foodName: "Soup", foodImage: "https://example.test/soup", price: 8, category: "lunch" };

test("legacy meals retain their price, photos and optional fields on partial edits", () => {
  assert.deepEqual(mealFields({ cuisine: " Thai " }, old), { cuisine: "Thai" });
  assert.equal(orderAmounts(old, 3).totalPrice, 24);
  assert.equal(mealFields(old).foodImage, old.foodImage);
  assert.deepEqual(mealFields({ stock: null }, old), { stock: null });
});

test("round the discounted unit price to cents before adding delivery once", () => {
  const meal = mealFields({ ...old, listPrice: 12.99, discountPercent: 15, deliveryFee: 2.5,
    photos: ["https://example.test/cover", old.foodImage], stock: 3,
    dietaryPreferences: ["Vegan", "Vegan"], allergens: ["Soy"] });
  assert.equal(meal.foodImage, meal.photos[0]);
  assert.equal(meal.price, 11.04);
  assert.equal(orderAmounts(meal, 3).totalPrice, 35.62);
  assert.deepEqual(meal.dietaryPreferences, ["Vegan"]);
  assert.equal(mealFields({ discountPercent: 0 }, meal).price, 12.99);
});

test("reject invalid inventory, money and photos", () => {
  for (const changes of [{ stock: -1 }, { stock: 0.5 }, { deliveryFee: -1 }, { price: 2.333 },
    { discountPercent: 100 }, { photos: [] }, { photos: ["javascript:bad"] },
    { photos: Array(7).fill(old.foodImage) }, { allergens: "nuts" }]) {
    assert.throws(() => mealFields(changes, old), RangeError);
  }
});

test("stock reservations reject overselling and only restore a cancelled order once", async () => {
  let stock = 3, placed;
  const meal = { ...old, _id: new ObjectId(), stock };
  const session = { withTransaction: run => run() };
  const db = {
    client: { withSession: run => run(session) }, ObjectId,
    meals: { updateOne(filter, update, options) {
      assert.equal(options.session, session);
      if (stock < filter.stock.$gte) return { modifiedCount: 0 };
      stock += update.$inc.stock;
      return { modifiedCount: 1 };
    } },
    orders: {
      insertOne(order) { placed = order; return { insertedId: 1 }; },
      findOneAndUpdate() { const previous = placed; placed = null; return previous; },
    },
  };
  const order = { mealId: String(meal._id), quantity: 2 };
  await reserve(db, meal, order);
  assert.equal(stock, 1);
  assert.equal(await reserve(db, meal, { ...order }), null);
  await cancel(db, {}, {});
  await cancel(db, {}, {});
  assert.equal(stock, 3);
});
