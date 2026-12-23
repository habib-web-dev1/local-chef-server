const { notify, send } = require("../notifications");
const { reviewFilter } = require("../meal-ratings");
const { visible, mealId, parseReview, present } = require("../review-data");
const { ObjectId } = require("mongodb");
const author = user => ({ $or: [{ reviewerUid: user.uid },
  { reviewerUid: null, reviewerEmail: user.email }] });
const invalid = res => res.status(400).send({ message: "Check the rating, comment and photos." });
const fields = { projection: { images: 0 } };

module.exports = (getDb, updateMealRating) => {
  const list = mode => async (req, res) => {
    const db = getDb();
    let filter = visible;
    if (mode === "meal") filter = { ...visible, ...reviewFilter(req.params.mealId) };
    if (mode === "mine") filter = author(req.user);
    if (mode === "admin") filter = {};
    if (mode === "chef") {
      const dishes = await db.meals.find({ "chef.uid": req.user.uid }, { projection: { _id: 1 } }).toArray();
      const ids = dishes.flatMap(d => [d._id, String(d._id)]);
      filter = { ...visible, $or: [{ foodId: { $in: ids } }, { mealId: { $in: ids } }] };
    }
    const cursor = db.reviews.find(filter, fields).sort({ createdAt: -1, _id: -1 });
    if (mode === "latest") cursor.limit(6);
    res.send(await present(db, await cursor.toArray(), mode));
  };

  const submitReview = async (req, res) => {
    const db = getDb();
    const id = req.body.mealId;
    const content = parseReview(req.body);
    if (!content || typeof id !== "string" || !/^[a-f0-9]{24}$/.test(id)) return invalid(res);
    const meal = await db.meals.findOne({ _id: new ObjectId(id) });
    if (!meal) return res.sendStatus(404);
    if (meal.chef?.uid === req.user.uid) return res.status(403).send({ message: "You cannot review your own meal." });
    const duplicate = () => res.status(409).send({ message: "You already reviewed this meal." });
    if (await db.reviews.findOne({ ...author(req.user), ...reviewFilter(id) }, fields)) return duplicate();
    try {
      const result = await db.reviews.insertOne({
        ...content, foodId: id, mealName: meal.foodName, createdAt: new Date(),
        reviewerUid: req.user.uid, reviewerEmail: req.user.email,
        reviewerName: req.dbUser.displayName || req.user.name, reviewerImage: req.dbUser.photoURL || req.user.image,
      });
      await updateMealRating(id);
      await notify(db, () => send(db, meal.chef?.uid, "review/" + result.insertedId, "reviews",
        "New customer review", meal.foodName, "kitchen-reviews?focus=" + result.insertedId, "chef"));
      res.status(201).send({ _id: result.insertedId });
    } catch (error) {
      if (error.code === 11000) return duplicate();
      throw error;
    }
  };

  const edit = remove => async (req, res) => {
    const db = getDb();
    const filter = { _id: new ObjectId(req.params.id), ...author(req.user) };
    const content = remove ? null : parseReview(req.body);
    if (!remove && !content) return invalid(res);
    const row = remove ? await db.reviews.findOneAndDelete(filter, fields) :
      await db.reviews.findOneAndUpdate(filter, { $set: { ...content, updatedAt: new Date() } }, fields);
    if (!row) return res.sendStatus(404);
    await updateMealRating(mealId(row));
    res.send({ success: true });
  };

  const votes = async (req, res) => {
    const rows = await getDb().reviews.find({ ...visible, helpfulBy: req.user.uid },
      { projection: { _id: 1 } }).toArray();
    res.send(rows.map(r => r._id));
  };

  const helpful = async (req, res) => {
    const { helpful } = req.body;
    if (typeof helpful !== "boolean") return res.sendStatus(400);
    const result = await getDb().reviews.updateOne({
      _id: new ObjectId(req.params.id), ...visible, $nor: author(req.user).$or,
    }, { [helpful ? "$addToSet" : "$pull"]: { helpfulBy: req.user.uid } });
    if (!result.matchedCount) return res.status(403).send({ message: "Only other customers' visible reviews can be voted on." });
    res.send({ success: true });
  };

  const reply = async (req, res) => {
    const db = getDb();
    const filter = { _id: new ObjectId(req.params.id), ...visible, replyHidden: { $ne: true } };
    const row = await db.reviews.findOne(filter, fields);
    if (!row || !ObjectId.isValid(mealId(row))) return res.sendStatus(404);
    if (!await db.meals.findOne({ _id: new ObjectId(mealId(row)), "chef.uid": req.user.uid })) return res.sendStatus(403);
    const text = req.body?.text;
    const remove = req.method === "DELETE";
    if (!remove && (typeof text !== "string" || !text.trim() || text.length > 1000)) return res.sendStatus(400);
    const update = remove ? { $unset: { reply: "" } } :
      { $set: { reply: { text: text.trim(), at: new Date(), chefUid: req.user.uid } } };
    const result = await db.reviews.updateOne(filter, update);
    if (result.matchedCount && !remove && !row.reply) await notify(db, async () => {
      const uid = row.reviewerUid || (row.reviewerEmail && (await db.users.findOne({ email: row.reviewerEmail }))?.uid);
      await send(db, uid, "reply/" + row._id, "reviews", "Your chef replied",
        row.mealName || "View your review", "my-reviews?focus=" + row._id);
    });
    res.sendStatus(result.matchedCount ? 200 : 409);
  };

  const moderate = async (req, res) => {
    const { hidden, target } = req.body;
    if (typeof hidden !== "boolean" || !["review", "reply"].includes(target)) return res.sendStatus(400);
    const filter = { _id: new ObjectId(req.params.id) };
    if (target === "reply") filter.reply = { $exists: true };
    const row = await getDb().reviews.findOneAndUpdate(filter, {
      $set: { [target === "reply" ? "replyHidden" : "hidden"]: hidden },
      $push: { moderation: { target, hidden, at: new Date(), adminUid: req.user.uid } },
    }, fields);
    if (!row) return res.sendStatus(404);
    if (target === "review") await updateMealRating(mealId(row));
    const reply = target === "reply";
    if (Boolean(reply ? row.replyHidden : row.hidden) !== hidden) await notify(getDb(), async () => {
      const uid = reply ? row.reply.chefUid : row.reviewerUid ||
        (row.reviewerEmail && (await getDb().users.findOne({ email: row.reviewerEmail }))?.uid);
      await send(getDb(), uid, "moderation/" + row._id + "/" + (row.moderation?.length || 0), "account",
        (reply ? "Chef reply" : "Review") + (hidden ? " hidden by moderator" : " restored"),
        row.mealName || "Review update", (reply ? "kitchen-reviews" : "my-reviews") + "?focus=" + row._id,
        reply ? "chef" : "personal");
    });
    res.send({ success: true });
  };

  const photo = admin => async (req, res) => {
    const index = Number(req.params.index);
    if (![0,1,2].includes(index)) return res.sendStatus(404);
    const row = await getDb().reviews.findOne({ _id: new ObjectId(req.params.id), ...(admin ? {} : visible) },
      { projection: { images: 1 } });
    const image = row?.images?.[index];
    if (!image) return res.sendStatus(404);
    res.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox" }).type("jpeg").send(Buffer.from(image.buffer));
  };

  return { list, submitReview, edit, helpful, votes, reply, moderate, photo };
};
