const test = require("node:test");
const assert = require("node:assert/strict");
const controller = require("./controllers/meals.controller");

test("meal search combines literal text, filters, stable paging and distinct options", async () => {
  const meals = {
    find(query) { this.query = query; return this; },
    sort(sort) { this.order = sort; return this; },
    skip(n) { this.offset = n; return this; },
    limit(n) { this.size = n; return this; },
    toArray() { return []; },
    countDocuments(query) { assert.deepEqual(query, this.query); return 13; },
    aggregate([{ $group }]) {
      const values = $group._id === "$category" ? ["Rice"] : ["Ali", null];
      return { toArray: async () => values.map(_id => ({ _id })) };
    },
  };
  const { getAllMeals } = controller(() => ({ meals }));
  let result;
  await getAllMeals({ query: {
    search: "Pie.", category: "Rice", chef: "Ali", minRating: "4",
    minPrice: "0", maxPrice: "20", page: "2", limit: "8",
    sort: "price", order: "asc", facets: "1",
  } }, { send(body) { result = body; } });
  assert.deepEqual(meals.query, {
    foodName: { $regex: "Pie\\.", $options: "i" },
    category: "Rice", $or: [{ "chef.name": "Ali" }, { chefName: "Ali" }],
    price: { $gte: 0, $lte: 20 }, rating: { $gte: 4 },
  });
  assert.deepEqual(meals.order, { price: 1, _id: 1 });
  assert.equal(meals.offset, 8);
  assert.equal(meals.size, 8);
  assert.deepEqual(result, { meals: [], currentPage: 2, totalPages: 2,
    totalItems: 13, categories: ["Rice"], chefs: ["Ali"] });
});

test("invalid filters are rejected before querying meals", async () => {
  const { getAllMeals } = controller(() => ({}));
  for (const query of [{ page: "0" }, { limit: "-1" }, { minRating: "6" },
    { minPrice: "9", maxPrice: "5" }, { chef: {} }]) {
    let code;
    await getAllMeals({ query }, {
      status(value) { code = value; return this; }, send() {},
    });
    assert.equal(code, 400);
  }
});
