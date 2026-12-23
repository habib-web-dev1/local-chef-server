const test = require("node:test");
const assert = require("node:assert/strict");
const { ObjectId } = require("mongodb");
const { PassThrough } = require("node:stream");
const { merge } = require("./routes/cart.route");
const { renderReceipt } = require("./receipt");
const { reconcile } = require("./recovery");

test("cart migration preserves overflow portions and excess dishes", () => {
  const current = Array.from({ length: 20 }, (_, i) => ({ mealId: String(i), quantity: 98 }));
  const result = merge(current, [{ mealId: "0", quantity: 3 }, { mealId: "new", quantity: 2 }]);
  assert.equal(current[0].quantity, 98);
  assert.equal(result.items[0].quantity, 99);
  assert.deepEqual(result.remaining, [{ mealId: "0", quantity: 2 }, { mealId: "new", quantity: 2 }]);
});

test("never release a reservation on an open, uncertain or mismatched Stripe response", async () => {
  const order = { _id: new ObjectId(), userUid: "buyer", status: "pending", trackingVersion: 1,
    payment: { status: "unpaid", checkoutSessionId: "cs_test_example" }, holdUntil: new Date(0) };
  assert.equal(await reconcile({}, order, { retrieve: async () => ({status:"open"}) }), "open");
  await assert.rejects(reconcile({}, order, { retrieve: async () => { throw new Error("Offline"); } }), /Offline/);
  await assert.rejects(reconcile({}, order, { retrieve: async () => ({payment_status:"paid"}) }), /mismatch/);
});

test("receipt generator creates a complete PDF for multiple kitchens including refunds", async () => {
  const stream = new PassThrough();
  const chunks = [];
  stream.on("data", chunk => chunks.push(chunk));
  const done = new Promise((resolve, reject) => stream.on("end",resolve).on("error",reject));
  await renderReceipt(["paid","refunded"].map(status=>({ _id:new ObjectId(), payment:{status},
    userEmail:"test@example.org", mealName:"Soup", totalPrice:8, deliveryFee:1, quantity:1 })), stream);
  await done;
  const pdf = Buffer.concat(chunks).toString("latin1");
  assert.match(pdf, /^%PDF-/);
  assert.match(pdf, /%%EOF\s*$/);
});
