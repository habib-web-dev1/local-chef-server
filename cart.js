const { normalize, price, account } = require("./rewards");
const { shipping, validateDelivery } = require("./delivery");
const { ObjectId } = require("mongodb");
const { orderAmounts } = require("./meal-options");

function validate(items) {
  if (!Array.isArray(items) || !items.length || items.length > 20 ||
    items.some(i => typeof i?.mealId !== "string" || !/^[a-f0-9]{24}$/.test(i.mealId) ||
      !Number.isSafeInteger(i.quantity) || i.quantity < 1 || i.quantity > 99) ||
    new Set(items.map(i => i.mealId)).size !== items.length) {
    throw new RangeError("Choose up to 20 different meals and 1-99 portions of each.");
  }
}

function quote(items, meals) {
  validate(items);
  const groups = new Map();
  for (const { mealId, quantity } of items) {
    const meal = meals.find(m => String(m._id) === mealId);
    if (!meal?.chef?.uid || (meal.status && meal.status !== "available") ||
        (meal.stock != null && meal.stock < quantity)) {
      throw new RangeError("Availability changed. Check quantities and remove unavailable dishes.");
    }
    const chef = meal.chef;
    if (!groups.has(chef.uid)) groups.set(chef.uid, { chefUid: chef.uid, chefEmail: chef.email,
      chefName: chef.name || "Local chef", items: [], quantity: 0, subtotal: 0, deliveryFee: 0 });
    const group = groups.get(chef.uid);
    const { unitPrice, listPrice, discountPercent, deliveryFee } = orderAmounts(meal, quantity);
    const cents = Math.round(unitPrice * 100) * quantity;
    group.items.push({ mealId, mealName: meal.foodName, mealImage: meal.foodImage, quantity,
      unitPrice, listPrice, discountPercent, reservedStock: meal.stock != null, lineTotal: cents / 100 });
    group.quantity += quantity;
    group.subtotal += cents;
    group.deliveryFee = Math.max(group.deliveryFee, deliveryFee);
  }
  let total = 0;
  for (const group of groups.values()) {
    const cents = group.subtotal + Math.round(group.deliveryFee * 100);
    group.totalPrice = cents / 100;
    group.subtotal /= 100;
    total += cents;
  }
  if (total < 50 || total > 99999999) throw new RangeError("Cart total is out of range.");
  return { groups: [...groups.values()], totalPrice: total / 100 };
}

async function placeCart(db, user, body) {
  const { items, requestId, paymentMethod = "stripe" } = body;
  if (!["cod", "stripe"].includes(paymentMethod)) throw new RangeError("Unknown payment method.");
  const cash = paymentMethod === "cod";
  const destination = shipping(body);
  validate(items);
  if (typeof requestId !== "string" || !/^[a-f0-9]{24}$/.test(requestId)) throw new RangeError("Invalid order details.");
  const root = new ObjectId(requestId);
  const rewards = normalize(body.rewards);
  const signature = JSON.stringify([items.map(i => [i.mealId, i.quantity, i.price, i.deliveryFee, i.chefUid]), destination.delivery || destination.shippingAddress, body.expectedTotal]) + (cash ? ":cod" : "") + (body.rewards ? JSON.stringify(rewards) : "");
  const replay = async session => {
    const previous = await db.orders.findOne({ _id: root }, { session });
    if (previous && (previous.userUid !== user.uid || previous.cartRequest !== signature)) {
      throw new RangeError("Order changed. Check My Orders before retrying.");
    }
    return previous;
  };
  try {
    return await db.client.withSession(session => session.withTransaction(async () => {
      const previous = await replay(session);
      if (previous) return previous;
      if (body.syncedCart === true) {
        const result = await db.carts.updateOne({
          _id: user.uid, requestId, items: items.map(({ mealId, quantity }) => ({ mealId, quantity })),
        }, { $set: { items: [], requestId: String(new ObjectId()) } }, { session });
        if (!result.matchedCount) throw new RangeError("Your cart changed. Refresh and check the updated items.");
      }
      const meals = await db.meals.find({ _id: { $in: items.map(i => new ObjectId(i.mealId)) } }, { session }).toArray();
      let { groups, totalPrice } = quote(items, meals);
      validateDelivery(destination, meals);
      await require("./kitchens").reserveSlot(db,groups.map(g=>g.chefUid),destination,session);
      if (cash && groups.some(g => g.chefUid === user.uid)) throw new RangeError("You cannot collect cash for your own purchase.");
      if (body.rewards) {
        const result = await price(db, user, groups, paymentMethod, rewards, session);
        totalPrice = result.total;
        groups.forEach((group, i) => {
          group.totalPrice = result.parts[i].total;
          group.rewards = result.parts[i].rewards;
        });
      } else if (db.rewardAccounts) {
        await account(db, user, session);
      }
      if (totalPrice !== body.expectedTotal || meals.some(m => {
        const i = items.find(i => i.mealId === String(m._id));
        return i.price !== m.price || i.deliveryFee !== (m.deliveryFee ?? 0) || i.chefUid !== m.chef.uid;
      })) throw new RangeError("Prices or delivery fees changed. Review the cart again.");
      for (const meal of meals) {
        if (meal.stock == null) continue;
        const item = items.find(i => i.mealId === String(meal._id));
        const result = await db.meals.updateOne({ _id: meal._id, stock: { $gte: item.quantity } },
          { $inc: { stock: -item.quantity } }, { session });
        if (!result.modifiedCount) throw new RangeError("Insufficient stock.");
      }
      const now = new Date();
      const commissionBps = (await db.finance?.findOne({ _id: "rate" }, { session }))?.bps ?? 0;
      const orders = groups.map((group, index) => ({
        ...group, _id: index ? new ObjectId() : root,
        ...(index ? {} : { cartRequest: signature }),
        commissionBps, ...(cash ? {} : { holdUntil: new Date(now.getTime() + 15 * 60000) }),
        checkoutId: requestId, checkoutTotal: totalPrice, checkoutCount: groups.length,
        mealName: group.items.map(i => i.mealName).join(", "), mealImage: group.items[0].mealImage,
        userUid: user.uid, userEmail: user.email, userName: user.displayName || user.name,
        ...destination, trackingVersion: 1, status: "pending", payment: { method: paymentMethod, status: cash ? "cash_due" : "unpaid" },
        createdAt: now, updatedAt: now, history: [{ status: "pending", at: now }],
      }));
      await db.orders.insertMany(orders, { session });
      return orders[0];
    }));
  } catch (error) {
    if (error.code === 11000) {
      const previous = await replay();
      if (previous) return previous;
      throw new RangeError("Another checkout is in progress. Refresh your orders.");
    }
    throw error;
  }
}

// Keep checkout session assignment and payment settlement atomic across kitchens.
async function updatePayment(db, order, filter, update) {
  if (!order.checkoutId) return db.orders.updateOne(filter, update);
  const { _id, ...conditions } = filter;
  return db.client.withSession(session => session.withTransaction(async () => {
    const query = { ...conditions, checkoutId: order.checkoutId };
    if (await db.orders.countDocuments(query, { session }) !== order.checkoutCount) return { matchedCount: 0 };
    return db.orders.updateMany(query, update, { session });
  }));
}

function stripeLines(orders) {
  return orders.flatMap(order => {
    const reduced = order.rewards?.discount || order.rewards?.points;
    const lines = reduced && !order.rewards.foodCents ? [] : reduced ? [{
      price_data: { currency: "usd", unit_amount: order.rewards.foodCents, product_data: {
        name: (order.chefName || "Kitchen") + " · discounted meals",
        description: order.items.map(i => i.quantity + " × " + i.mealName).join(", ").slice(0, 450),
      } }, quantity: 1,
    }] : order.items.map(item => ({
      price_data: { currency: "usd", unit_amount: Math.round(item.unitPrice * 100),
        product_data: { name: item.mealName + (item.discountPercent ? " (" + item.discountPercent + "% off)" : ""),
          images: item.mealImage ? [item.mealImage] : [], description: "Chef: " + order.chefName } },
      quantity: item.quantity,
    }));
    if (order.deliveryFee) lines.push({ price_data: { currency: "usd",
      product_data: { name: "Delivery - " + order.chefName }, unit_amount: Math.round(order.deliveryFee * 100) }, quantity: 1 });
    return lines;
  });
}

module.exports = { validate, placeCart, quote, updatePayment, stripeLines };
