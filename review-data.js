const { ObjectId } = require("mongodb");
const visible = { hidden: { $ne: true } };
const mealId = row => String(row.foodId ?? row.mealId);
const text = value => typeof value === "string" ? value.trim() : "";

function parseReview(body) {
  const rating = Number(body.rating);
  const comment = text(body.comment);
  if (!["string", "number"].includes(typeof body.rating) || !Number.isInteger(rating) || rating < 1 || rating > 5 ||
    !comment || comment.length > 2000) return null;
  const fields = { rating, comment };
  if (body.photos !== undefined) {
    if (!Array.isArray(body.photos) || body.photos.length > 3) return null;
    const images = [];
    for (const data of body.photos) {
      if (typeof data !== "string" || data.length > 540000 || !data.startsWith("data:image/jpeg;base64,")) return null;
      const bytes = Buffer.from(data.slice(23), "base64");
      if (bytes.length > 400000 || bytes.length < 20 || bytes.readUIntBE(0, 3) !== 0xffd8ff ||
          bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) return null;
      images.push(bytes);
    }
    fields.images = images;
    fields.photoCount = images.length;
  }
  return fields;
}

// Match a purchase to its buyer and dish together. Legacy reviews only have email.
function purchased(review, orders) {
  return orders.some(order => order.status === "delivered" && order.payment?.status === "paid" &&
    (review.reviewerUid ? order.userUid === review.reviewerUid :
      !!review.reviewerEmail && order.userEmail === review.reviewerEmail) &&
    (order.items || [order]).some(item => String(item.mealId) === mealId(review)));
}

async function present(db, rows, mode = "public") {
  const internal = ["mine", "admin", "chef"].includes(mode);
  const canInspectReply = mode === "admin" || mode === "chef";
  const ids = [...new Set(rows.map(mealId))].flatMap(id => ObjectId.isValid(id) ? [id, new ObjectId(id)] : [id]);
  const orders = rows.length && db.orders ? await db.orders.find({
    status: "delivered", "payment.status": "paid",
    $or: [{ mealId: { $in: ids } }, { "items.mealId": { $in: ids } }],
  }, { projection: { userUid: 1, userEmail: 1, status: 1, "payment.status": 1, mealId: 1, "items.mealId": 1 } }).toArray() : [];
  return rows.map(row => ({
    _id: row._id, foodId: mealId(row), mealName: text(row.mealName),
    reviewerName: text(row.reviewerName).includes("@") ? "Customer" : text(row.reviewerName) || "Customer",
    reviewerImage: text(row.reviewerImage), rating: Number(row.rating), comment: text(row.comment),
    createdAt: row.createdAt, updatedAt: row.updatedAt, verified: purchased(row, orders),
    helpfulCount: row.helpfulBy?.length || 0, photoCount: row.photoCount || 0,
    reply: row.reply && (!row.replyHidden || canInspectReply) ? { text: row.reply.text, at: row.reply.at } : null,
    ...(internal ? { hidden: !!row.hidden, replyHidden: !!row.replyHidden } : {}),
  }));
}

module.exports = { visible, mealId, parseReview, purchased, present };
