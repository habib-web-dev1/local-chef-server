const { present, visible } = require("./review-data");
const { ObjectId } = require("mongodb");

// Link meals to an active profile by ownership, never by a mutable display name.
const withStore = [
  { $lookup: { from: "users", localField: "chef.uid", foreignField: "uid",
    pipeline: [
      { $match: { role: "chef", status: "active", uid: { $type: "string", $ne: "" } } },
      { $lookup: { from:"chefVerifications",localField:"uid",foreignField:"_id",as:"credential",
        let:{name:"$displayName"},pipeline:[
          { $match:{state:"approved",$expr:{$and:[{$gt:["$validUntil","$$NOW"]},{$eq:["$name","$$name"]}]}} },
          { $project:{validUntil:1,_id:0} }
        ] } },
      { $project: { _id: 1, displayName: 1, verifiedUntil:{$first:"$credential.validUntil"} } }, { $limit: 1 },
    ], as: "store" } },
  { $set: { verifiedUntil: { $ifNull:[{$first:"$store.verifiedUntil"},null] }, storeId: { $first: "$store._id" }, storeName: { $first: "$store.displayName" } } },
  { $unset: "store" },
];

const text = value => typeof value === "string" ? value.trim() : "";
const name = value => text(value).includes("@") ? "" : text(value);
const score = values => values.length
  ? Math.round(values.reduce((sum, r) => sum + r.rating, 0) / values.length * 10) / 10 : 0;

function profile(user, dishes, feedback, detail) {
  const displayName = name(user.displayName) || "Local chef";
  const menu = [];
  const reviews = [];
  for (const dish of dishes) {
    const ratings = feedback.get(String(dish._id)) || [];
    for (const review of ratings) {
      reviews.push({ ...review, _id: review._id, rating: review.rating, comment: text(review.comment),
        reviewerName: name(review.reviewerName) || "Customer", createdAt: review.createdAt,
        mealName: text(dish.foodName) });
    }
    if (dish.status !== "available" || (dish.stock != null && dish.stock <= 0) ||
        !Number.isFinite(dish.price) || dish.price <= 0) continue;
    menu.push({
      _id: dish._id, foodName: text(dish.foodName), foodImage: text(dish.foodImage),
      category: text(dish.category), cuisine: text(dish.cuisine), description: text(dish.description),
      estimatedDeliveryTime: dish.estimatedDeliveryTime, portion: dish.portion,
      dietaryPreferences: dish.dietaryPreferences, allergens: dish.allergens,
      price: dish.price, listPrice: dish.listPrice, discountPercent: dish.discountPercent,
      stock: dish.stock, status: dish.status, deliveryFee: dish.deliveryFee,
      rating: score(ratings), reviewsCount: ratings.length, chefName: displayName,
    });
  }
  const tags = [...new Set(menu.map(m => m.cuisine || m.category).filter(Boolean))];
  const summary = {
    _id: user._id, displayName, photoURL: text(user.photoURL),
    specialty: text(user.specialty), tags, cover: menu[0]?.foodImage,
    totalMeals: menu.length, rating: score(reviews), reviewsCount: reviews.length,
  };
  if (!detail) return summary;
  reviews.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
  return { ...summary, bio: text(user.chefDetails?.bio), menu, reviews };
}

async function credentialDates(db,chefs) {
  const approved = db.verifications ? await db.verifications.find({
    _id:{$in:chefs.map(c=>c.uid)},state:"approved",validUntil:{$gt:new Date()}
  },{projection:{validUntil:1,name:1}}).toArray() : [];
  const credentials = new Map(approved.map(row=>[row._id,row]));
  return chef => {
    const row=credentials.get(chef.uid);
    return row && row.name===chef.displayName ? row.validUntil : null;
  };
}

async function storefronts(db, id) {
  const chefs = await db.users.find({ role: "chef", status: "active",
    uid: { $type: "string", $ne: "" }, ...(id ? { _id: new ObjectId(id) } : {}) },
    { projection: { uid: 1, displayName: 1, photoURL: 1, specialty: 1, "chefDetails.bio": 1 } }).toArray();
  if (!chefs.length) return [];
  const dishes = await db.meals.find({ "chef.uid": { $in: chefs.map(c => c.uid) } },
    { projection: id ? { "chef.email": 0 } : { "chef.uid": 1, foodImage: 1, category: 1,
      cuisine: 1, price: 1, status: 1, stock: 1 } }).sort({ createdAt: -1, _id: 1 }).toArray();
  const ids = dishes.flatMap(d => [d._id, String(d._id)]);
  const feedback = new Map();
  const reviews = await db.reviews.find({ ...visible, $or: [{ foodId: { $in: ids } }, { mealId: { $in: ids } }] },
    { projection: { rating: 1, foodId: 1, mealId: 1,
      ...(id ? { reviewerName: 1, reviewerEmail: 1, reviewerUid: 1, comment: 1, createdAt: 1, reply: 1, replyHidden: 1, photoCount: 1, helpfulBy: 1 } : {}) } }).toArray();
  for (const row of id ? await present(db, reviews) : reviews) {
    const rating = Number(row.rating);
    if (!Number.isFinite(rating) || rating < 1 || rating > 5) continue;
    const key = String(row.foodId ?? row.mealId);
    if (!feedback.has(key)) feedback.set(key, []);
    feedback.get(key).push({ ...row, rating });
  }
  const menus = new Map();
  for (const dish of dishes) {
    if (!menus.has(dish.chef.uid)) menus.set(dish.chef.uid, []);
    menus.get(dish.chef.uid).push(dish);
  }
  const validUntil=await credentialDates(db,chefs);
  return chefs.map(c => ({...profile(c, menus.get(c.uid) || [], feedback, !!id),verifiedUntil:validUntil(c)}))
    .sort((a, b) => b.rating - a.rating || b.reviewsCount - a.reviewsCount ||
      a.displayName.localeCompare(b.displayName));
}

function handler(getDb, top = false) {
  return async (req, res) => {
    const id = req.params.id;
    if (id && !ObjectId.isValid(id)) return res.sendStatus(404);
    try {
      const rows = await storefronts(getDb(), id);
      if (id) return rows.length ? res.send(rows[0]) : res.sendStatus(404);
      return res.send(top ? rows.filter(c => c.totalMeals).slice(0, 4) : rows);
    } catch (error) {
      console.error("Storefront query failed", error.name);
      return res.sendStatus(500);
    }
  };
}

module.exports = { credentialDates, withStore, handler, storefronts };
