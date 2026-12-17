const test = require("node:test");
const assert = require("node:assert/strict");
const { ObjectId } = require("mongodb");
process.env.STRIPE_SECRET_KEY = "test-placeholder";
const controller = require("./controllers/payment.controller");

test("checkout requires ownership and a matching paid Stripe session", async () => {
  const id = new ObjectId();
  const user = { uid: "customer", email: "customer@example.invalid" };
  const order = { _id: id, totalPrice: 40, payment: { status: "unpaid" } };
  const body = { order: { _id: String(id), totalPrice: 1 }, orderId: String(id), transactionId: "cs_test_fixture" };
  let writes = 0;
  const orders = {
    findOne: async filter => filter.userUid === user.uid && filter.userEmail === user.email ? order : null,
    updateOne: async (filter, update) => {
      assert.equal(filter.userUid, user.uid);
      if (update.$set["payment.checkoutSessionId"]) {
        order.payment.checkoutSessionId = update.$set["payment.checkoutSessionId"];
      } else writes++;
      return { matchedCount: 1 };
    },
  };
  const session = { metadata: { orderId: String(id), userUid: user.uid },
    currency: "usd", amount_total: 4000, payment_status: "unpaid", created: 1 };
  const sessions = {
    create: async (options, config) => {
      assert.equal(config.idempotencyKey, "order-" + id + "-initial");
      assert.equal(options.line_items[0].price_data.unit_amount, 4000);
      return { id: body.transactionId, url: "https://example.invalid" };
    },
    retrieve: async () => session,
  };
  const api = controller(() => ({ orders, ObjectId }), sessions);
  const res = {
    sendStatus(code) { this.code = code; },
    send(data) { this.data = data; },
  };
  for (const handler of Object.values(api)) {
    res.code = null;
    await handler({ user: { ...user, uid: "other" }, body }, res);
    assert.equal(res.code, 404);
  }
  await api.createCheckoutSession({ user, body }, res);
  assert.equal(res.data.url, "https://example.invalid");
  await api.updateOrderPaymentStatus({ user, body }, res);
  assert.equal(res.code, 403);
  session.payment_status = "paid";
  session.amount_total = 100;
  await api.updateOrderPaymentStatus({ user, body }, res);
  assert.equal(writes, 0);
  session.amount_total = 4000;
  await api.updateOrderPaymentStatus({ user, body }, res);
  assert.equal(writes, 1);
  assert.equal(res.data.success, true);
  session.status = "open";
  session.url = "https://example.invalid/reused";
  await api.createCheckoutSession({ user, body }, res);
  assert.equal(res.data.url, session.url);
  session.status = "complete";
  process.env.CLIENT_URL = "https://example.invalid";
  await api.createCheckoutSession({ user, body }, res);
  const redirect = new URL(res.data.url);
  assert.equal(redirect.pathname, "/dashboard/payment-success");
  assert.equal(redirect.searchParams.get("session_id"), body.transactionId);
});
