const { notify, orderEvent } = require("./notifications");
// Reserve inventory and insert the order together. A failed insert rolls back the reservation.
async function reserve(db, meal, order) {
  return db.client.withSession(session => session.withTransaction(async () => {
    const filter = { _id: meal._id, deliveryZones: meal.deliveryZones ?? null, price: meal.price, deliveryFee: meal.deliveryFee ?? null,
      status: meal.status ?? null };
    if (meal.stock != null) {
      const result = await db.meals.updateOne(
        { ...filter, stock: { $gte: order.quantity } },
        { $inc: { stock: -order.quantity } }, { session }
      );
      if (!result.modifiedCount) return null;
      order.reservedStock = true;
    } else if (!await db.meals.findOne({ ...filter, stock: null }, { session })) {
      return null;
    }
    await require("./kitchens").reserveSlot(db,[order.chefUid],order,session);
    return db.orders.insertOne(order, { session });
  }));
}

async function cancel(db, filter, update) {
  const rows = await db.client.withSession(session => session.withTransaction(async () => {
    const order = await db.orders.findOneAndUpdate(filter, update, { session, returnDocument: "before" });
    const cancelled = order ? [order] : [];
    if (order?.checkoutId && order.payment.status === "unpaid") {
      const siblings = await db.orders.find({ checkoutId: order.checkoutId, userUid: order.userUid,
        _id: { $ne: order._id }, status: "pending", "payment.status": "unpaid" }, { session }).toArray();
      if (siblings.length + 1 !== order.checkoutCount) throw new Error("Inconsistent checkout");
      for (const sibling of siblings) {
        await db.orders.updateOne({ _id: sibling._id }, update, { session });
        cancelled.push(sibling);
      }
    }
    for (const item of cancelled.flatMap(o => o.items || [o])) {
      if (!item.reservedStock) continue;
      await db.meals.updateOne(
        { _id: new db.ObjectId(item.mealId), stock: { $type: "number" } },
        { $inc: { stock: item.quantity } }, { session }
      );
    }
    return cancelled;
  }));
  await notify(db, async () => {
    for (const order of rows) {
      await orderEvent(db, order, "cancelled", update.$set.cancellationReason);
      if (update.$set["payment.status"] === "refund_pending") await orderEvent(db, order, "refund_pending");
    }
  });
  return { modifiedCount: rows.length ? 1 : 0 };
}

module.exports = { reserve, cancel };
