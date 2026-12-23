const test = require("node:test");
const assert = require("node:assert/strict");
const { ObjectId } = require("mongodb");
const { quote, stripeLines, updatePayment, placeCart } = require("./cart");
const meals = [1, 1, 2].map((chef, i) => ({
  _id: new ObjectId(), chef: { uid: "chef" + chef }, foodName: "Dish " + i,
  stock: i === 1 ? null : 3, price: 11.04, listPrice: 12.99, discountPercent: 15,
  deliveryFee: [1, 2.5, 3][i],
}));
const items = meals.map(m => ({ mealId: String(m._id), quantity: 2,
  chefUid: m.chef.uid, price: m.price, deliveryFee: m.deliveryFee }));

test("one Stripe payment uses discounted prices and one maximum fee per kitchen", () => {
  const { groups, totalPrice } = quote(items, meals);
  assert.equal(totalPrice, 71.74);
  assert.deepEqual(groups.map(g => g.totalPrice), [46.66, 25.08]);
  const lines = stripeLines(groups);
  assert.equal(lines.length, 5);
  assert.equal(lines.reduce((v, l) => v + l.quantity * l.price_data.unit_amount, 0), 7174);
  assert.equal(groups[0].items[1].reservedStock, false);
});

test("reject missing dishes, overselling, invalid quantities and duplicate IDs", () => {
  for (const quantity of [0, -1, 1.2, 4, "1", 100]) {
    assert.throws(() => quote([{ ...items[0], quantity }], meals), RangeError);
  }
  for (const input of [[], [items[0], items[0]], [null]]) assert.throws(() => quote(input, meals), RangeError);
  assert.throws(() => quote(items, meals.slice(1)), RangeError);
});

const client = { withSession: cb => cb({ withTransaction: fn => fn() }) };
test("a stale kitchen price prevents all reservations even when the total matches", async () => {
  const db = { client, orders: { findOne: async () => null },
    meals: { find: () => ({ toArray: async () => meals }) } };
  await assert.rejects(placeCart(db, {}, { requestId: String(new ObjectId()), shippingAddress: "Test",
    expectedTotal: 71.74, items: items.map(i => ({ ...i, price: 1 })) }), /Prices/);
});

test("incomplete payment groups cannot be settled", async () => {
  const db = { client, orders: { countDocuments: async () => 1 } };
  assert.equal((await updatePayment(db, { checkoutId: "group", checkoutCount: 2 }, {}, {})).matchedCount, 0);
});
