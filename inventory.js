// Reserve inventory and insert the order together. A failed insert rolls back the reservation.
async function reserve(db, meal, order) {
  return db.client.withSession(session => session.withTransaction(async () => {
    const filter = { _id: meal._id, price: meal.price, deliveryFee: meal.deliveryFee ?? null,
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
    return db.orders.insertOne(order, { session });
  }));
}

async function cancel(db, filter, update) {
  return db.client.withSession(session => session.withTransaction(async () => {
    const order = await db.orders.findOneAndUpdate(filter, update, { session, returnDocument: "before" });
    if (order?.reservedStock) {
      await db.meals.updateOne(
        { _id: new db.ObjectId(order.mealId), stock: { $type: "number" } },
        { $inc: { stock: order.quantity } }, { session }
      );
    }
    return { modifiedCount: order ? 1 : 0 };
  }));
}

module.exports = { reserve, cancel };
