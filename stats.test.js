const test = require("node:test");
const assert = require("node:assert/strict");
const admin = require("./controllers/admin.controller");

test("monthly and overall revenue agree and exclude unpaid deliveries", async () => {
  const collection = {
    find: () => ({ toArray: async () => [] }),
    countDocuments: async () => 0,
    aggregate(pipeline) {
      if (!pipeline[0].$match) return { toArray: async () => [] };
      assert.deepEqual(pipeline[0].$match, { "payment.status": "paid" });
      assert.deepEqual(pipeline[1].$group._id.$dateToString.date.$convert.input,
        { $ifNull: ["$paidAt", "$createdAt"] });
      return { toArray: async () => [
        { month: "2026-01", revenue: 12.1 }, { month: "2026-02", revenue: 3.2 },
      ] };
    },
  };
  const api = admin(() => ({ orders: collection, users: collection, meals: collection }));
  let stats;
  await api.getPlatformStats({}, { send(data) { stats = data; } });
  assert.equal(stats.revenue, 15.3);
  assert.equal(stats.monthlyRevenue.length, 2);
});
