const test = require("node:test");
const assert = require("node:assert/strict");
const { entry } = require("./routes/finance.route");
const { ObjectId, MongoClient } = require("mongodb");
const paid = { totalPrice: 12.05, deliveryFee: 2, status: "delivered", payment: { status: "paid" } };

test("round fees per kitchen, exclude delivery and preserve legacy totals", () => {
  assert.equal(entry(paid).fee, 0);
  assert.equal(entry(paid).net, 1205);
  const row = entry({ ...paid, commissionBps: 1000 });
  assert.equal(row.fee, 101);
  assert.equal(row.net, 1104);
});

test("no earnings on incomplete or refunded orders", () => {
  for (const change of [{ status: "pending" }, { status: "cancelled" },
    { payment: { status: "cash_due" } }, { payment: { status: "refunded" } }]) {
    const row = entry({ ...paid, commissionBps: 1000, ...change });
    assert.equal(row.fee + row.net, 0);
  }
});

test("two kitchens, COD, settlement permissions and Stripe sandbox", { skip: !process.env.TEST_FINANCE_DB }, async t => {
  require("dotenv").config({ quiet: true });
  assert.match(process.env.STRIPE_SECRET_KEY, /^sk_test_/);
  const stripe = require("stripe")(process.env.STRIPE_SECRET_KEY);
  const client = new MongoClient(process.env.DATABASE_URI);
  const db = client.db("qa_finance_" + new ObjectId());
  t.after(async () => {
    try { await db.dropDatabase(); } finally { await client.close(); }
  });
  const data = { client, ObjectId };
  for (const key of ["meals", "orders", "finance", "users", "notifications", "coupons", "rewardAccounts"]) data[key] = db.collection(key);
  const express = require("express");
  const app = express();
  app.use(express.json());
  const verifyToken = (req, res, next) => {
    const uid = req.get("actor");
    req.user = req.dbUser = { uid, email: uid + "@example.com", status: "active",
      role: uid.startsWith("chef") ? "chef" : uid };
    next();
  };
  for (const path of ["orders", "finance", "payment", "rewards"]) {
    app.use("/" + path, require("./routes/" + path + ".route")({ verifyToken, getDb: () => data }));
  }
  const server = app.listen(0, "127.0.0.1");
  await require("events").once(server, "listening");
  t.after(() => server.close());
  async function call(actor, path, body, expected = 200) {
    const res = await fetch("http://127.0.0.1:" + server.address().port + path, {
      method: !body ? "GET" : ["/orders", "/payment/create-checkout-session", "/rewards/quote", "/rewards/coupons"].includes(path) ? "POST" : "PATCH",
      headers: { actor, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    assert.equal(res.status, expected, path + " returned " + res.status + (res.ok ? "" : text.slice(0, 150)));
    return text.startsWith("{") ? JSON.parse(text) : text;
  }
  const meals = ["chef1","chef2"].map(uid => ({ _id: new ObjectId(), chef: { uid, name: uid },
    price: 8, deliveryFee: 2, foodName: "Soup", stock: 2 }));
  await data.meals.insertMany(meals);
  const body = { requestId: String(new ObjectId()), paymentMethod: "cod", shippingAddress: "Test street",
    expectedTotal: 20, items: meals.map(m => ({ mealId: String(m._id), quantity: 1, price: 8, deliveryFee: 2, chefUid: m.chef.uid })) };
  await call("user", "/finance/earnings", null, 403);
  await call("chef1", "/finance/admin", null, 403);
  await call("chef1", "/finance/rate", { bps: 1000 }, 403);
  await call("admin", "/finance/rate", { bps: -1 }, 400);
  await call("admin", "/finance/rate", { bps: 1000 });
  await call("user", "/orders", body, 201);
  await call("user", "/orders", body, 201);
  await call("user", "/orders", { ...body, paymentMethod: "stripe" }, 409);
  assert.equal(await data.orders.countDocuments(), 2);
  const id = body.requestId;
  const path = "/orders/" + id + "/status";
  const sessionPath = "/payment/create-checkout-session";
  await call("user", sessionPath, { orderId: id }, 409);
  await call("user", "/orders/" + id + "/receipt", null, 409);
  await call("chef2", path, { status: "accepted" }, 403);
  await call("admin", "/finance/rate", { bps: 2000 });
  for (const status of ["accepted", "processing", "out_for_delivery"]) await call("chef1", path, { status });
  const collect = { status: "delivered", cashCollected: true, amount: 10 };
  await call("chef1", path, { status: "delivered" }, 409);
  await call("chef1", path, { ...collect, amount: 9 }, 409);
  await call("chef1", path, collect);
  await call("chef1", path, collect, 409);
  assert.match(await call("user", "/orders/" + id + "/receipt"), /^%PDF/);
  const second = await data.orders.findOne({ chefUid: "chef2" });
  await call("user", "/orders/cancel/" + second._id, {});
  assert.equal((await data.meals.findOne({ _id: meals[1]._id })).stock, 2);
  const report = await call("chef1", "/finance/earnings");
  assert.equal(report.rows.length, 1);
  assert.equal(report.rows[0].net, 920);
  const settle = "/finance/settle/" + id;
  await call("chef1", settle, { cents: 80 }, 403);
  await call("admin", settle, { cents: 90 }, 409);
  await call("admin", settle, { cents: 80 });
  await call("admin", settle, { cents: 80 }, 409);
  assert.ok((await call("admin", "/finance/admin")).rows.find(r => r.id === id).settledAt);
  await data.meals.updateMany({}, { $set: { stock: 20 } });
  const code = "SOUP25";
  const offer = { code, minCents: 1000, percent: 25, expiresAt: new Date(Date.now() + 86400000).toISOString() };
  await call("user", "/rewards/coupons", offer, 403);
  await call("admin", "/rewards/coupons", { ...offer, percent: 90 }, 400);
  await call("admin", "/rewards/coupons", offer, 201);
  await call("admin", "/rewards/coupons", offer, 409);
  const wallet = uid => call(uid, "/rewards");
  const preview = (rewards, status = 200) => call("guest", "/rewards/quote", { ...body, rewards }, status);
  const inviter = await wallet("friend");
  const referral = inviter.code;
  await preview({ referral: (await wallet("guest")).code }, 400);
  await preview({ coupon: "expired" }, 400);
  assert.equal((await preview({ coupon: "soup25" })).total, 16);
  await call("admin", "/rewards/coupons/" + code, { active: false });
  await preview({ coupon: code }, 400);
  await call("admin", "/rewards/coupons/" + code, { active: true });
  const initial = await preview({ referral });
  assert.equal(initial.total, 18.4);
  const first = { ...body, requestId: String(new ObjectId()), expectedTotal: initial.total, rewards: { referral } };
  await call("guest", "/orders", { ...first, expectedTotal: 1 }, 409);
  await call("guest", "/orders", first, 201);
  await call("guest", "/orders", first, 201);
  assert.equal((await wallet("guest")).balance, 0);
  await preview({ referral }, 400);
  const parts = await data.orders.find({ checkoutId: first.requestId }).toArray();
  for (const part of parts) {
    for (const status of ["accepted", "processing", "out_for_delivery", "delivered"]) {
      await call(part.chefUid, "/orders/" + part._id + "/status", { status, cashCollected: true, amount: 9.2 });
    }
  }
  assert.equal((await wallet("friend")).balance, 100);
  assert.equal((await wallet("guest")).balance, 114);
  assert.match(await call("guest", "/orders/" + first.requestId + "/receipt"), /^%PDF/);
  const rewards = { coupon: code, redeem: true };
  const next = await preview(rewards);
  assert.equal(next.total, 14.86);
  const two = [1, 2].map(() => ({ ...body, expectedTotal: next.total, rewards, requestId: String(new ObjectId()) }));
  const outcomes = await Promise.allSettled(two.map(item => call("guest", "/orders", item, 201)));
  assert.equal(outcomes.filter(x => x.status === "fulfilled").length, 1);
  assert.match(outcomes.find(x => x.status === "rejected").reason.message, /returned 409/);
  assert.equal((await wallet("guest")).balance, 0);
  await preview({ coupon: code }, 400);
  const reserved = await data.orders.find({ userUid: "guest", status: "pending" }).toArray();
  assert.equal(reserved.length, 2);
  for (const [i, row] of reserved.entries()) {
    await call("guest", "/orders/cancel/" + row._id, {});
    assert.equal((await wallet("guest")).balance, (i+1)*57);
  }
  assert.equal((await preview(rewards)).total, 14.86);
  const orderId = String(new ObjectId());
  await call("user", "/orders", { ...body, requestId: orderId, paymentMethod: "stripe", rewards: { coupon: code }, expectedTotal: 16 }, 201);
  await call("user", sessionPath, { orderId });
  const row = await data.orders.findOne({ _id: new ObjectId(orderId) });
  const session = await stripe.checkout.sessions.retrieve(row.payment.checkoutSessionId);
  assert.equal(session.livemode, false);
  try { assert.equal(session.amount_total, 1600); } finally { await stripe.checkout.sessions.expire(session.id); }
});
