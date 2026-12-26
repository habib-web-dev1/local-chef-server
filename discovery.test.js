const test = require("node:test");
const assert = require("node:assert/strict");
const discovery = require("./controllers/discovery");

test("discovery uses qualified orders and available dishes without disclosing order data", async () => {
  let menu, ranked;
  const empty = { aggregate: () => ({ toArray: async () => [] }) };
  const db = { reviews: empty, favorites: empty,
    meals: { aggregate(pipeline) { menu = pipeline; return { toArray: async () => [] }; } },
    orders: { aggregate(pipeline) { if (!pipeline[0].$match.createdAt) ranked = pipeline; return { toArray: async () => [] }; } },
  };
  await discovery(() => db)({}, { send(value) {
    assert.deepEqual(value, { categories: [], newest: [], popular: [], trending: [] });
  } });
  assert.equal(menu[0].$match.status, "available");
  assert.deepEqual(menu[1].$sort, { createdAt: -1, _id: -1 });
  const { categories, newest } = menu[2].$facet;
  assert.deepEqual(categories[1].$group.count, { $sum: 1 });
  assert.equal(newest[1].$limit, 4);
  assert.deepEqual(ranked[0].$match.status.$in, ["accepted", "processing", "out_for_delivery", "delivered"]);
  assert.deepEqual(ranked[3].$group.orders, { $sum: 1 });
  assert.equal(ranked[6].$match["dish.status"], "available");
  assert.equal(ranked[7].$sort.orders, -1);
  assert.equal(ranked[8].$limit, 4);
  assert.equal(ranked[9].$replaceRoot.newRoot, "$dish");
  assert.deepEqual(ranked[13].$project, newest[5].$project);
  assert.equal(ranked[13].$project["chef.email"], undefined);
});
