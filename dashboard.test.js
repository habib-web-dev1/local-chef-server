const { test } = require("node:test");
const assert = require("node:assert/strict");
const { ObjectId } = require("mongodb");
process.env.STRIPE_SECRET_KEY = "test-placeholder";
const chef = { uid: "verified", email: "fixture@example.invalid", role: "chef",
  chefDetails: { chefId: "approved-id" } };
function response() {
  return {
    status(code) { this.code = code; return this; },
    sendStatus(code) { this.code = code; },
    send(data) { this.data = data; },
  };
}

test("published meals use the approved chef profile", async () => {
  let meal;
  const meals = { insertOne: async value => { meal = value; return { insertedId: 1 }; } };
  const api = require("./controllers/meals.controller")(() => ({ meals }));
  const res = response();
  await api.createMeal({ dbUser: chef, body: { price: 2, foodName: "Soup", category: "lunch", foodImage: "https://example.test/a.jpg", chef: { chefId: "ignored" } } }, res);
  assert.equal(res.code, 201);
  assert.equal(meal.chef.chefId, chef.chefDetails.chefId);
  assert.equal(meal.chef.uid, chef.uid);
});

test("chef updates require a valid transition and guard against concurrent changes", async () => {
  let filter;
  const order = { _id: new ObjectId(), chefUid: chef.uid, payment: { status: "unpaid" }, status: "pending" };
  const orders = {
    findOne: async () => order,
    findOneAndUpdate: async query => { filter = query; return order; },
  };
  const api = require("./controllers/orders.controller")(() => ({ orders, ObjectId, client: { withSession: fn => fn({ withTransaction: cb => cb() }) } }));
  const req = { user: chef, params: { id: String(new ObjectId()) }, body: { status: "delivered" } };
  const res = response();
  await api.updateOrderStatus(req, res);
  assert.equal(res.code, 409);
  assert.equal(filter, undefined);
  req.body.status = "cancelled";
  await api.updateOrderStatus(req, res);
  assert.equal(filter.status, "pending");
  assert.equal(filter["payment.status"], "unpaid");
});

test("approval does not close a request when the applicant is missing", async () => {
  const request = { status: "pending", userId: chef.uid, userEmail: chef.email, requestType: "chef-role" };
  const api = require("./controllers/admin.controller")(() => ({
    requests: { findOne: async () => request }, users: { findOne: async () => null },
  }));
  const res = response();
  await api.processRoleRequest({ user: { uid: "admin" }, params: { id: String(new ObjectId()) },
    body: { status: "approved" } }, res);
  assert.equal(res.code, 409);
});

test("a repeated pending application returns a conflict", async () => {
  const requests = { updateOne(filter, update, options) {
    assert.deepEqual(filter, { userId: chef.uid, requestType: "admin-role", status: "pending" });
    assert.equal(update.$setOnInsert.userEmail, chef.email);
    assert.equal(options.upsert, true);
    return { upsertedCount: 0 };
  }};
  const res = response();
  await require("./controllers/admin.controller")(() => ({ requests })).submitRoleRequest(
    { user: chef, dbUser: chef, body: { requestType: "admin-role" } }, res);
  assert.equal(res.code, 409);
});

test("chef edit reads and writes by UID with fallback only for legacy meals", async () => {
  const meals = { findOne(filter) {
    assert.deepEqual(filter.$or, [{ "chef.uid": chef.uid }, { "chef.uid": null, "chef.email": chef.email }]);
    return null;
  }};
  const res = response();
  await require("./controllers/meals.controller")(() => ({ meals, ObjectId })).updateMeal(
    { user: chef, params: { id: String(new ObjectId()) } }, res);
  assert.equal(res.code, 404);
});
