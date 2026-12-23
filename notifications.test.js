const test = require("node:test");
const assert = require("node:assert/strict");
const { ObjectId } = require("mongodb");
const { checkoutEvent, orderEvent, scope, send } = require("./notifications");

function fixture() {
  const rows = new Map();
  const db = {
    ObjectId,
    notifications: { updateOne({ _id }, { $setOnInsert }) {
      if (!rows.has(_id)) rows.set(_id, $setOnInsert);
    } },
    users: {
      findOne: () => ({ notificationPreferences: { reviews: false } }),
      find: query => {
        assert.deepEqual(query, { role: "admin", status: "active" });
        return { toArray: () => [{ uid: "admin1" }, { uid: "admin2" }] };
      },
    },
  };
  return { db, rows };
}

const order = { _id: new ObjectId(), userUid: "buyer", chefUid: "chef", mealName: "Soup" };

test("duplicate multi-kitchen settlement leaves read and dismissed states intact", async () => {
  const { db, rows } = fixture();
  const first = { ...order, checkoutId: "cart" };
  const second = { ...first, _id: new ObjectId(), chefUid: "other" };
  db.orders = { find: () => ({ toArray: () => [first, second] }) };
  await checkoutEvent(db, first, "paid");
  const items = [...rows.values()];
  assert.deepEqual(items.map(row => row.uid), ["buyer", "chef", "buyer", "other"]);
  items[0].dismissed = true;
  items[1].read = true;
  await checkoutEvent(db, first, "paid");
  assert.equal(rows.size, 4);
  assert.equal([...rows.values()][0].dismissed, true);
  assert.equal([...rows.values()][1].read, true);
});

test("refund failure reaches buyer and active administrators, never the chef", async () => {
  const { db, rows } = fixture();
  await orderEvent(db, order, "refund_failed");
  assert.deepEqual([...rows.values()].map(row => row.uid), ["buyer", "admin1", "admin2"]);
  assert.deepEqual(scope({ uid: "buyer", role: "user" }), {
    uid: "buyer", audience: { $in: ["personal", "user"] }, dismissed: false,
  });
});

test("review preference suppresses optional alerts but not a moderation notice", async () => {
  const { db, rows } = fixture();
  for (const kind of ["reviews", "account"]) await send(db, "buyer", kind, kind, "Notice", "Review", "my-reviews");
  assert.deepEqual([...rows.values()].map(row => row.category), ["account"]);
});

test("notify only on reaching low stock or selling out", async () => {
  for (const stock of [3, 2, 0]) {
    const { db, rows } = fixture();
    const mealId = new ObjectId();
    db.meals = { find: () => ({ toArray: () => [{ _id: mealId, foodName: "Soup", stock }] }) };
    await orderEvent(db, { ...order, mealId, reservedStock: true, quantity: 1 }, "pending");
    assert.equal(rows.size, stock === 2 ? 1 : 2);
  }
});
