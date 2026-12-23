const { withRatings } = require("../meal-ratings");
const { ObjectId } = require("mongodb");

// Never use an email match to override a different account's UID.
const owner = ({ uid, email }) => ({
  $or: [{ userUid: uid }, { userUid: null, userEmail: email }],
});
const valid = id => typeof id === "string" && /^[a-f\d]{24}$/i.test(id);
const savedMeal = (user, id) => ({
  ...owner(user), mealId: { $in: [id.toLowerCase(), new ObjectId(id)] },
});

module.exports = getDb => {
  async function addFavorite(req, res) {
    const { favorites, meals } = getDb();
    const id = req.body?.mealId;
    if (!valid(id)) return res.sendStatus(400);
    const meal = await meals.findOne({ _id: new ObjectId(id) });
    if (!meal) return res.status(404).send({ message: "Meal not found" });
    const result = await favorites.updateOne(savedMeal(req.user, id), {
      $setOnInsert: {
        userUid: req.user.uid, userEmail: req.user.email, mealId: id.toLowerCase(),
        mealName: meal.foodName, createdAt: new Date(),
      },
    }, { upsert: true });
    res.status(result.upsertedCount ? 201 : 200).send({ message: "Saved to favorites" });
  }

  async function getFavorites(req, res) {
    const rows = await getDb().favorites.aggregate([
      { $match: owner(req.user) },
      { $group: {
        _id: { $convert: { input: "$mealId", to: "objectId", onError: null, onNull: null } },
        savedAt: { $max: "$createdAt" },
      } },
      { $sort: { savedAt: -1, _id: -1 } },
      { $lookup: { from: "meals", localField: "_id", foreignField: "_id", as: "meal" } },
      { $unwind: "$meal" },
      { $replaceRoot: { newRoot: "$meal" } },
      { $unset: ["chef.email", "chef.uid"] },
      ...withRatings,
    ]).toArray();
    res.send(rows);
  }

  async function removeFavorite(req, res) {
    const { mealId } = req.params;
    if (!valid(mealId)) return res.sendStatus(400);
    // Clear duplicate legacy saves as one action. Repeating removal is safe.
    await getDb().favorites.deleteMany(savedMeal(req.user, mealId));
    res.send({ message: "Meal removed from favorites" });
  }

  return { addFavorite, getFavorites, removeFavorite };
};
