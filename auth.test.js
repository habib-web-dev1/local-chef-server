const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { authentication } = require("./auth");
process.env.STRIPE_SECRET_KEY = "test-placeholder";

async function fixture(t) {
  const account = { uid: "fixture", email: "user@example.invalid", role: "user", status: "active" };
  const db = {
    users: {
      findOne: async query => {
        if (query.$or) return account;
        return query.uid === account.uid && query.email === account.email ? account : null;
      },
      find: () => ({ toArray: async () => [] }),
    },
    orders: { find: () => ({ sort: () => ({ toArray: async () => [] }) }) },
  };
  const getDb = () => db;
  const auth = authentication(getDb, async token => {
    if (token !== "fixture") throw new Error("Rejected by verifier");
    return { uid: "fixture", email: "user@example.invalid", role: "admin" };
  });
  const app = express();
  app.use(express.json());
  for (const route of ["users", "orders", "admin", "meals", "payment"]) {
    app.use("/" + route, require("./routes/" + route + ".route")({ ...auth, getDb }));
  }
  const server = app.listen(0, "127.0.0.1");
  await require("node:events").once(server, "listening");
  t.after(() => server.close());
  const request = (path, token = "fixture", body) =>
    fetch("http://127.0.0.1:" + server.address().port + path, {
      headers: { authorization: token ? "Bearer " + token : "", "content-type": "application/json" },
      method: body ? "POST" : "GET", body: JSON.stringify(body),
    });
  return { request, account, db };
}

test("protected routes reject missing and rejected credentials", async t => {
  const { request } = await fixture(t);
  for (const token of ["", "invalid"]) {
    for (const path of ["/users/profile", "/orders/my-orders", "/admin/stats", "/meals/my-meals"]) {
      assert.equal((await request(path, token)).status, 401);
    }
    assert.equal((await request("/users", token, {})).status, 401);
  }
});

test("roles come from current account, not the token or registration body", async t => {
  const { request, account } = await fixture(t);
  const profile = await request("/users", "fixture", { role: "admin", uid: "other" });
  assert.deepEqual(await profile.json(), account);
  for (const role of ["user", "chef", "admin"]) {
    account.role = role;
    assert.equal((await request("/users/profile")).status, 200);
    assert.equal((await request("/orders/chef-requests")).status, role === "chef" ? 200 : 403);
    assert.equal((await request("/users/all")).status, role === "admin" ? 200 : 403);
    if (role !== "admin") assert.equal((await request("/admin/stats")).status, 403);
  }
  account.status = "fraud";
  assert.equal((await request("/users/all")).status, 403);
  assert.equal((await request("/users/profile")).status, 403);
  account.status = "active";
  account.uid = "different";
  assert.equal((await request("/users", "fixture", {})).status, 403);
  assert.equal((await request("/users/all")).status, 403);
});

test("new profiles only get verified identity and default customer access", async t => {
  const { request, db, account } = await fixture(t);
  db.users.findOne = async query => query.$or ? null : account;
  db.users.updateOne = async (_, update) => Object.assign(account, update.$setOnInsert);
  const response = await request("/users", "fixture", { role: "chef", email: "other@example.invalid" });
  assert.equal(response.status, 200);
  assert.equal(account.email, "user@example.invalid");
  assert.equal(account.role, "user");
  assert.equal(account.status, "active");
});
