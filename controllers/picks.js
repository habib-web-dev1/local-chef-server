const { ObjectId } = require("mongodb");
const { withStore } = require("../storefronts");
const { withRatings } = require("../meal-ratings");
const card = require("./public-card");
const confirmed = { $in: ["accepted", "processing", "out_for_delivery", "delivered"] };
const available = { status: "available", stock: { $ne: 0 } };
const ids = rows => rows.flatMap(row => (row.items || [row]).map(i => String(i.mealId)));
const valid = id => typeof id === "string" && /^[a-f0-9]{24}$/.test(id);

function recommend(menu, views, saved, purchased) {
  const weights = new Map();
  function add(list, weight) {
    for (const id of list) weights.set(id, (weights.get(id) || 0) + weight);
  }
  add(views, 1);
  add(saved, 3);
  add(purchased, 4);
  const seeds = menu.filter(m => weights.has(String(m._id)));
  const terms = meal => new Set((Array.isArray(meal.ingredients) ? meal.ingredients : [])
    .map(s => String(s).trim().toLowerCase()).filter(Boolean));
  return menu.filter(m => !weights.has(String(m._id)) && m.status === "available" && m.stock !== 0)
    .map(m => {
      const ingredients = terms(m);
      let score = 0;
      for (const seed of seeds) {
        const shared = [...terms(seed)].filter(i => ingredients.has(i)).length;
        const match = (m.category && seed.category === m.category ? 3 : 0)
          + (m.cuisine && m.cuisine === seed.cuisine ? 4 : 0)
          + (m.chef?.uid && seed.chef?.uid === m.chef.uid ? 2 : 0)
          + Math.min(shared, 3);
        score += match * Math.min(weights.get(String(seed._id)), 12);
      }
      return { id: m._id, score };
    }).filter(x => x.score).sort((a,b) => b.score - a.score).slice(0, 4).map(x => x.id);
}

const picks = getDb => async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const { meals, orders, favorites } = getDb();
  const views = req.body?.views;
  if (!Array.isArray(views) || views.length > 12 || !views.every(valid)) return res.sendStatus(400);
  let saved = [], purchased = [];
  if (req.user) {
    const owner = { $or: [{ userUid: req.user.uid }, { userUid: null, userEmail: req.user.email }] };
    const recent = (collection, match) => collection.find(match, { projection: { mealId: 1, "items.mealId": 1 } })
      .sort({ createdAt: -1 }).limit(30).toArray();
    [saved, purchased] = await Promise.all([recent(favorites, owner), recent(orders, { ...owner, status: confirmed })]);
  }
  const history = [...new Set(views)];
  if (!history.length && !saved.length && !purchased.length) return res.send({ recent: [], picks: [] });
  const menu = await meals.find({}, { projection: {
    category: 1, cuisine: 1, ingredients: 1, "chef.uid": 1, status: 1, stock: 1,
  } }).sort({ createdAt: -1, _id: -1 }).toArray();
  const best = recommend(menu, history, ids(saved), ids(purchased));
  const cards = await meals.aggregate([
    { $match: { _id: { $in: [...best, ...history.map(id => new ObjectId(id))] }, status: "available" } },
    ...withStore, { $project: card }, ...withRatings,
  ]).toArray();
  const ordered = keys => keys.map(id => cards.find(m => String(m._id) === String(id))).filter(Boolean);
  res.send({ recent: ordered(history), picks: ordered(best).filter(m => m.stock !== 0) });
};

async function trending({ orders, meals, reviews, favorites }) {
  const createdAt = { $gte: new Date(Date.now() - 30 * 86400000), $lte: new Date() };
  const counts = (collection, match, key) => collection.aggregate([
    { $match: { createdAt, ...match } },
    { $project: { dish: key } }, { $unwind: "$dish" },
    { $group: { _id: { $toString: "$dish" }, count: { $sum: 1 } } },
  ]).toArray();
  const signals = await Promise.all([
    counts(orders, { status: confirmed }, { $ifNull: ["$items.mealId", ["$mealId"]] }),
    counts(favorites, {}, "$mealId"),
    counts(reviews, { hidden: { $ne: true }, rating: { $gte: 4 } }, { $ifNull: ["$foodId", "$mealId"] }),
  ]);
  const scores = new Map();
  signals.forEach((rows, i) => rows.forEach(({ _id, count }) => {
    if (valid(_id)) scores.set(_id, (scores.get(_id) || 0) + count * [4, 1, 2][i]);
  }));
  const ranked = [...scores.keys()].sort((a, b) => scores.get(b) - scores.get(a)).map(id => new ObjectId(id));
  if (!ranked.length) return [];
  return meals.aggregate([
    { $match: { ...available, _id: { $in: ranked } } },
    { $set: { rank: { $indexOfArray: [ranked, "$_id"] } } },
    { $sort: { rank: 1 } }, { $limit: 4 }, ...withStore, { $project: card }, ...withRatings,
  ]).toArray();
}
module.exports = { picks, recommend, trending };
