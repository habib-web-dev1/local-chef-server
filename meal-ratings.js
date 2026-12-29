// Both generations of review documents are kept in place.
const mealKey = { $toString: { $ifNull: ["$foodId", "$mealId"] } };
const validScore = [
  { $project: { score: { $convert: { input: "$rating", to: "double", onError: null, onNull: null } } } },
  { $match: { score: { $gte: 1, $lte: 5 } } },
  { $group: { _id: null, count: { $sum: 1 }, average: { $avg: "$score" } } },
];

const { ObjectId } = require("mongodb");
function reviewFilter(id) {
  const ids = ObjectId.isValid(id) ? [String(id), new ObjectId(id)] : [String(id)];
  // Nest the alternative keys so combining this with an author's $or retains both.
  return { $and: [{ $or: [{ foodId: { $in: ids } }, { foodId: null, mealId: { $in: ids } }] }] };
}
const withRatings = [
  { $lookup: {
    from: "reviews",
    let: { dish: { $toString: "$_id" } },
    pipeline: [{ $match: { hidden: { $ne: true }, $expr: { $eq: [mealKey, "$$dish"] } } }, ...validScore],
    as: "scores",
  } },
  { $set: {
    rating: { $round: [{ $ifNull: [{ $first: "$scores.average" }, 0] }, 1] },
    reviewsCount: { $ifNull: [{ $first: "$scores.count" }, 0] },
  } },
  { $unset: "scores" },
];

module.exports = { reviewFilter, withRatings };
