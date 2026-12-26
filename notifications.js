const { createHash } = require("node:crypto");
const optional = ["reviews", "stock"];
const categories = ["orders", "payments", "reviews", "stock", "account", "messages", "support"];
const defaults = { reviews: true, stock: true };

function scope(user) {
  return { uid: user.uid, audience: { $in: ["personal", user.role] }, dismissed: false };
}

// A repeated webhook or retry must never reopen a read or dismissed notification.
async function send(db, uid, key, category, title, message, path, audience = "personal") {
  if (!db.notifications || !uid) return;
  if (optional.includes(category)) {
    const account = await db.users.findOne({ uid }, { projection: { notificationPreferences: 1 } });
    if (account?.notificationPreferences?.[category] === false) return;
  }
  const _id = createHash("sha256").update(JSON.stringify([uid, audience, key])).digest("hex");
  const result = await db.notifications.updateOne({ _id }, { $setOnInsert: {
    uid, audience, category, title, message: String(message).slice(0, 220),
    path: "/dashboard/" + path, createdAt: new Date(), read: false, dismissed: false,
  } }, { upsert: true });
  if (result?.upsertedCount && db.pushDevices) {
    await require("./push").deliver(db, uid, audience, category, "/dashboard/" + path, _id);
  }
}

async function admins(db, ...event) {
  if (!db.notifications) return;
  const users = await db.users.find({ role: "admin", status: "active" }, { projection: { uid: 1 } }).toArray();
  await Promise.all(users.map(user => send(db, user.uid, ...event, "admin")));
}

// Await delivery on serverless hosts. A notification failure must not cause a
// successful payment or order to be retried by the client.
async function notify(db, work) {
  if (!db.notifications) return;
  try { await work(); }
  catch (err) { console.error("Notification delivery failed", err.name, err.code); }
}

const titles = {
  pending: "Order placed", accepted: "Order accepted", processing: "Your meal is being prepared",
  out_for_delivery: "Out for delivery", delivered: "Order delivered", cancelled: "Order cancelled",
  paid: "Payment confirmed", refund_pending: "Refund requested", refunded: "Refund completed",
  refund_failed: "Refund needs attention",
};

async function orderEvent(db, order, stage, reason) {
  const id = String(order._id);
  const key = "order/" + id + "/" + stage;
  const label = "#" + id.slice(-8) + " · " + (order.mealName || "Meal order");
  const payment = ["paid", "refund_pending", "refunded", "refund_failed"].includes(stage);
  await send(db, order.userUid, key, payment ? "payments" : "orders", titles[stage],
    reason ? reason + " · " + label : label, "my-orders?focus=" + id);
  const cashOrder = stage === "pending" && order.payment?.method === "cod";
  if (cashOrder || stage === "paid" || stage === "cancelled") {
    const chefUid = order.chefUid || (order.chefEmail && (await db.users.findOne({ email: order.chefEmail }))?.uid);
    await send(db, chefUid, key, "orders", cashOrder ? "New cash on delivery order" : stage === "paid" ? "New paid order" : "Order cancelled",
      label, "order-requests?focus=" + id, "chef");
  }
  if (stage === "refund_failed") {
    await admins(db, key, "payments", "Refund failed", "Review order " + id, "platform-stats?focus=" + id);
  }
  if (stage === "pending") {
    const items = (order.items || [order]).filter(item => item.reservedStock);
    if (!items.length) return;
    const meals = await db.meals.find({ _id: { $in: items.map(i => new db.ObjectId(i.mealId)) },
      stock: { $lte: 3, $gte: 0 }, "chef.uid": order.chefUid }).toArray();
    for (const meal of meals) {
      const item = items.find(i => String(i.mealId) === String(meal._id));
      if (meal.stock && meal.stock + item.quantity <= 3) continue;
      await send(db, order.chefUid, key + "/" + meal._id, "stock", meal.stock ? "Low stock" : "Sold out",
        meal.foodName + " · " + meal.stock + " left", "update-meal/" + meal._id, "chef");
    }
  }
}

function checkoutEvent(db, order, stage, reason) {
  return notify(db, async () => {
    const orders = order.checkoutId
      ? await db.orders.find({ checkoutId: order.checkoutId, userUid: order.userUid }).toArray()
      : [order];
    for (const row of orders) await orderEvent(db, row, stage, reason);
  });
}

module.exports = { send, notify, admins, scope, categories, optional, defaults, orderEvent, checkoutEvent };
