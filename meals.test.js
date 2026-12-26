const test = require("node:test");
const assert = require("node:assert/strict");
const controller = require("./controllers/meals.controller");

test("meal search combines literal text, filters, stable paging and distinct options", async () => {
  const meals = {
    aggregate(stages) {
      if (stages[1]?.$group?.max) {
        return { toArray: async () => [{ min: 8, max: 40 }] };
      }
      const [{ $group }] = stages;
      if (!$group) {
        this.query = stages[0].$match;
        const join = stages.findIndex(stage => stage.$lookup);
        const filter = stages.findIndex(stage => stage.$match?.rating);
        assert.ok(join > 0 && filter > join);
        assert.deepEqual(stages[filter].$match.rating, { $gte: 4 });
        const facet = stages.at(-1).$facet;
        assert.deepEqual(facet.totals, [{ $count: "count" }]);
        [this.order, this.offset, this.size] = facet.meals.map(stage => Object.values(stage)[0]);
        return { toArray: async () => [{ meals: [], totals: [{ count: 13 }] }] };
      }
      const values = $group._id === "$category" ? ["Rice"] : $group._id.startsWith("$chef") ? ["Ali", null] : [];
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
    $and: [{ $or: ["foodName", "category", "cuisine", "ingredients", "dietaryPreferences", "chef.name", "chefName", "description"]
      .map(key => ({ [key]: { $regex: "Pie\\.", $options: "i" } })) }],
    category: "Rice", $or: [{ "chef.name": "Ali" }, { chefName: "Ali" }],
    price: { $gte: 0, $lte: 20 },
  });
  assert.deepEqual(meals.order, { price: 1, _id: 1 });
  assert.equal(meals.offset, 8);
  assert.equal(meals.size, 8);
  assert.deepEqual(result, { meals: [], currentPage: 2, totalPages: 2,
    totalItems: 13, priceRange: { min: 8, max: 40 }, categories: ["Rice"], chefs: ["Ali"], cuisines: [], diets: [] });
});

test("invalid filters are rejected before querying meals", async () => {
  const { getAllMeals } = controller(() => ({}));
  for (const query of [{ page: "0" }, { limit: "-1" }, { minRating: "6" },
    { minPrice: "9", maxPrice: "5" }, { chef: {} }, { category: ["lunch", {}] }, { available: "no" }, { maxMinutes: "-5" }]) {
    let code;
    await getAllMeals({ query }, {
      status(value) { code = value; return this; }, send() {},
    });
    assert.equal(code, 400);
  }
});

test("public summary counts only active chefs, available dishes and delivered orders", async () => {
  const counter = (match, value) => ({ countDocuments(filter) {
    assert.deepEqual(filter, match);
    return value;
  } });
  const { getSummary } = controller(() => ({
    users: counter({ role: "chef", status: "active" }, 2),
    meals: counter({ status: "available", stock: { $ne: 0 } }, 6),
    reviews: counter({ hidden: { $ne: true } }, 3),
    orders: counter({ status: "delivered" }, 1),
  }));
  await getSummary({}, { send(data) {
    assert.deepEqual(data, { chefs: 2, dishes: 6, feedback: 3, delivered: 1 });
  } });
});

test("combined categories, availability and delivery filters run before pagination", async () => {
  const meals = { aggregate(stages) {
    const query = stages[0].$match;
    assert.deepEqual(query.category, { $in: ["breakfast", "lunch"] });
    assert.equal(query.status, "available");
    const pattern = query.$expr.$let.vars.estimate.$regexFind.regex;
    assert.equal(pattern.exec("15-30 mins")[1], "30");
    assert.equal(pattern.exec("25 minutes")[1], "25");
    assert.equal(pattern.test("1 hour"), false);
    return { toArray: async () => [{ meals: [], totals: [] }] };
  } };
  await controller(() => ({ meals })).getAllMeals({ query: {
    category: ["breakfast", "lunch"], available: "1", maxMinutes: "30",
  } }, { send(value) { assert.equal(value.totalItems, 0); } });
});
