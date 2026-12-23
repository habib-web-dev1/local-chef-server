const { test } = require("node:test");
const assert = require("node:assert/strict");
const { ObjectId } = require("mongodb");
const stripe = require("stripe")("sk_test_fixture");
const webhook = require("./webhook");
const { cancelPending, settle, recordRefund } = require("./fulfillment");
process.env.STRIPE_WEBHOOK_SECRET = "whsec_fixture";
process.env.STRIPE_SECRET_KEY = "sk_test_fixture";
function fixture() {
  const order = { _id: new ObjectId(), trackingVersion: 1, status: "pending", totalPrice: 12,
    chefUid: "chef", userUid: "buyer", quantity: 2, reservedStock: true, mealId: String(new ObjectId()),
    payment: { status: "unpaid", checkoutSessionId: "cs_test_fixture" } };
  const session = { id: order.payment.checkoutSessionId, payment_status: "paid", amount_total: 1200,
    currency: "usd", payment_intent: "pi_test", metadata: { orderId: String(order._id), userUid: "buyer" } };
  const events = [];
  let stock = 0;
  function apply(filter, update) {
    if (typeof filter.status === "string" && filter.status !== order.status) return { matchedCount: 0 };
    if (filter["payment.status"] !== order.payment.status) return { matchedCount: 0 };
    for (const [key, value] of Object.entries(update.$set)) {
      if (key.startsWith("payment.")) order.payment[key.slice(8)] = value;
      else order[key] = value;
    }
    if (update.$push) events.push(update.$push.history.status);
    return { matchedCount: 1, modifiedCount: 1 };
  }
  const db = { ObjectId, client: { withSession: fn => fn({ withTransaction: cb => cb() }) },
    meals: { updateOne: async (_, update) => { stock += update.$inc.stock; } },
    orders: { findOne: async () => order, updateOne: apply,
      findOneAndUpdate: async (filter, update) => apply(filter, update).matchedCount ? order : null } };
  const deliver = (type, bad = false) => {
    const payload = JSON.stringify({ type, data: { object: session } });
    const signature = stripe.webhooks.generateTestHeaderString({ payload, secret: process.env.STRIPE_WEBHOOK_SECRET });
    let code;
    return webhook(() => db, stripe)({ body: Buffer.from(payload + (bad ? " " : "")),
      headers: { "stripe-signature": signature } }, { sendStatus: c => { code = c; } }).then(() => code);
  };
  return { db, order, session, events, deliver, stock: () => stock };
}

test("signed checkout and browser return settle once, tampering fails", async () => {
  const { db, order, session, events, deliver } = fixture();
  assert.equal(await deliver("checkout.session.completed", true), 400);
  assert.equal(await settle(db, order, { ...session, id: "cs_other" }), false);
  assert.equal(await deliver("checkout.session.completed"), 200);
  assert.equal(await deliver("checkout.session.completed"), 200);
  assert(await settle(db, order, session));
  assert.deepEqual(events, ["paid"]);
});

test("checkout expiration restores reserved stock once and leaves legacy orders alone", async () => {
  const { order, deliver, stock, session } = fixture();
  session.payment_status = "unpaid";
  order.trackingVersion = undefined;
  await deliver("checkout.session.expired");
  assert.equal(stock(), 0);
  order.trackingVersion = 1;
  await deliver("checkout.session.expired");
  await deliver("checkout.session.expired");
  assert.equal(stock(), 2);
});

test("paid cancellation uses one stable full refund and ignores late pending events", async () => {
  const { db, order, session, stock, events } = fixture();
  await settle(db, order, session);
  let refund;
  const gateway = { checkout: { sessions: { retrieve: async () => session } },
    refunds: { create: async (data, options) => {
      assert.equal(options.idempotencyKey, "cancel-" + order._id);
      assert.equal(data.amount, 1200);
      return refund = { ...data, id: "re_fixture", currency: "usd", status: "succeeded" };
    } } };
  assert(await cancelPending(db, gateway, { ...order, payment: { ...order.payment } }, "Declined by chef"));
  await recordRefund(db, { ...refund, status: "pending" });
  assert.equal(stock(), 2);
  assert.deepEqual(events, ["paid", "cancelled", "refunded"]);
  assert.equal(order.payment.status, "refunded");
});

test("chef cannot skip stages or start unpaid preparation", async () => {
  const { db, order, session, events } = fixture();
  const api = require("./controllers/orders.controller")(() => db);
  const advance = async (status, uid = "chef") => {
    let code = 200;
    await api.updateOrderStatus({ params: { id: String(order._id) }, user: { uid }, body: { status } },
      { send() {}, status(c) { code = c; return this; }, sendStatus(c) { code = c; } });
    return code;
  };
  assert.equal(await advance("accepted"), 409);
  await settle(db, order, session);
  assert.equal(await advance("accepted", "other"), 403);
  assert.equal(await advance("delivered"), 409);
  for (const stage of ["accepted", "processing", "out_for_delivery", "delivered"]) {
    assert.equal(await advance(stage), 200);
  }
  assert.equal(events.length, 5);
});

test("daily cleanup rechecks unpaid reservations and excludes opened sessions", async () => {
  const { releaseAbandoned } = require("./maintenance");
  const { db, order, stock } = fixture();
  db.orders.find = filter => {
    assert.equal(filter.trackingVersion, 1);
    assert.equal(filter.createdAt.$lte.getTime(), 0);
    return { limit: () => ({ toArray: async () => [order] }) };
  };
  const update = db.orders.findOneAndUpdate;
  db.orders.findOneAndUpdate = (filter, change) => {
    assert.equal(filter["payment.checkoutSessionId"], null);
    return order.payment.checkoutSessionId ? null : update(filter, change);
  };
  assert.equal(await releaseAbandoned(db, 86400000), 0);
  delete order.payment.checkoutSessionId;
  assert.equal(await releaseAbandoned(db, 86400000), 1);
  assert.equal(stock(), 2);
});
