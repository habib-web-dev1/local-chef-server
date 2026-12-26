const { withStore } = require("../storefronts");
const { withRatings } = require("../meal-ratings");

const card = require("./public-card");
const { trending: getTrends } = require("./picks");
const newestFirst = { createdAt: -1, _id: -1 };

function discoveryPipelines() {
  const menu = [
    { $match: { status: "available", stock: { $ne: 0 } } },
    { $sort: newestFirst },
    { $facet: {
      categories: [
        { $match: { category: { $type: "string", $regex: /\S/ } } },
        { $group: { _id: "$category", count: { $sum: 1 }, image: { $first: "$foodImage" } } },
        { $sort: { _id: 1 } },
        { $project: { _id: 0, name: "$_id", count: 1, image: 1 } },
      ],
      newest: [
        { $match: { createdAt: { $type: "date" } } },
        { $limit: 4 }, ...withStore, { $project: card }, ...withRatings,
      ],
    } },
  ];
  const popular = [
    { $match: { status: { $in: ["accepted", "processing", "out_for_delivery", "delivered"] } } },
    { $project: { mealId: { $ifNull: ["$items.mealId", ["$mealId"]] } } },
    { $unwind: "$mealId" },
    { $group: {
      _id: { $convert: { input: "$mealId", to: "objectId", onError: null, onNull: null } },
      orders: { $sum: 1 },
    } },
    { $lookup: { from: "meals", localField: "_id", foreignField: "_id", as: "dish" } },
    { $unwind: "$dish" },
    { $match: { "dish.status": "available", "dish.stock": { $ne: 0 } } },
    { $sort: { orders: -1, "dish.createdAt": -1, _id: -1 } },
    { $limit: 4 },
    { $replaceRoot: { newRoot: "$dish" } },
    ...withStore, { $project: card },
    ...withRatings,
  ];
  return { menu, popular };
}

module.exports = getDb => async (_req, res) => {
  const { meals, orders } = getDb();
  const pipelines = discoveryPipelines();
  const [[feed], popular, trending] = await Promise.all([
    meals.aggregate(pipelines.menu).toArray(),
    orders.aggregate(pipelines.popular).toArray(),
    getTrends(getDb()),
  ]);
  res.send({ categories: feed?.categories ?? [], newest: feed?.newest ?? [], popular, trending });
};
