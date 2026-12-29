const { checkoutEvent, notify, orderEvent } = require("./notifications");
const { updatePayment } = require("./cart");
const { cancel } = require("./inventory");

const nextStage = { pending: "accepted", accepted: "processing", processing: "out_for_delivery", out_for_delivery: "delivered" };
const change = (status, fields = {}) => {
  const at = new Date();
  return { $set: { ...fields, updatedAt: at }, $push: { history: { status, at } } };
};

function matches(order, session) {
  return session.payment_status === "paid" && session.currency === "usd" &&
    session.amount_total === Math.round((order.checkoutTotal ?? order.totalPrice) * 100) &&
    session.metadata?.orderId === String(order.checkoutId || order._id) && session.metadata.userUid === order.userUid &&
    (!order.payment.checkoutSessionId || order.payment.checkoutSessionId === session.id);
}

// Both the browser return and Stripe delivery may arrive first, or be repeated.
async function settle(db, order, session) {
  if (!matches(order, session)) return false;
  if (order.payment.status === "paid") return order.payment.transactionId === session.id;
  const result = await updatePayment(db, order, {
    _id: order._id, userUid: order.userUid, status: { $ne: "cancelled" },
    "payment.status": "unpaid", "payment.checkoutSessionId": { $in: [null, session.id] },
  }, change("paid", {
    "payment.status": "paid", "payment.transactionId": session.id,
    "payment.intent": session.payment_intent, paidAt: new Date(),
  }));
  if (result.matchedCount) {
    await checkoutEvent(db, order, "paid");
    return true;
  }
  const latest = await db.orders.findOne({ _id: order._id });
  return latest?.payment?.status === "paid" && latest.payment.transactionId === session.id;
}

async function recordRefund(db, refund) {
  const id = refund.metadata?.orderId;
  if (!id || !db.ObjectId.isValid(id)) return;
  const status = refund.status === "succeeded" ? "refunded" :
    ["failed", "canceled"].includes(refund.status) ? "refund_failed" : "refund_pending";
  const query = {
    _id: new db.ObjectId(id), $or: [{status:"cancelled"},{status:"delivered","dispute.state":"approved","payment.method":{$ne:"cod"}}], "payment.intent": refund.payment_intent,
    "payment.status": "refund_pending", totalPrice: refund.amount / 100,
    "payment.refundId": { $in: [null, refund.id] },
  };
  if (refund.currency !== "usd" || !refund.payment_intent) return;
  const fields = { "payment.refundId": refund.id, "payment.status": status };
  const result = await db.orders.updateOne(query, status === "refund_pending" ? { $set: fields } : change(status, fields));
  if (result?.matchedCount) await notify(db, async () => {
    const order = await db.orders.findOne({ _id: query._id });
    if (order) await orderEvent(db, order, status);
  });
}

async function refundOrder(db, stripe, order) {
  const orderId = String(order._id);
  const refund = order.payment.refundId
    ? await stripe.refunds.retrieve(order.payment.refundId)
    : await stripe.refunds.create({
      payment_intent: order.payment.intent, amount: Math.round(order.totalPrice * 100),
      metadata: { orderId },
    }, { idempotencyKey: "cancel-" + orderId });
  await recordRefund(db, refund);
}

async function cancelPending(db, stripe, order, reason) {
  const pay = order.payment || {};
  const filter = { _id: order._id, status: "pending", "payment.status": pay.status ?? null,
    "payment.checkoutSessionId": pay.checkoutSessionId ?? null };
  const fields = { status: "cancelled", cancellationReason: reason };
  if (pay.status === "cash_due") fields["payment.status"] = "void";
  if (pay.status === "paid") {
    const session = await stripe.checkout.sessions.retrieve(pay.transactionId);
    if (!matches(order, session) || !session.payment_intent) return false;
    fields["payment.intent"] = session.payment_intent;
    fields["payment.status"] = "refund_pending";
  } else if (pay.checkoutSessionId) {
    const session = await stripe.checkout.sessions.retrieve(pay.checkoutSessionId);
    if (session.status === "open") await stripe.checkout.sessions.expire(session.id);
    else if (session.status !== "expired") return false;
  }
  // Persist the refund request with the stock restoration before contacting Stripe.
  const result = await cancel(db, filter, change("cancelled", fields));
  if (!result.modifiedCount) return false;
  if (pay.status === "paid") await refundOrder(db, stripe, { ...order,
    payment: { ...pay, intent: fields["payment.intent"] } });
  return true;
}

module.exports = { nextStage, change, settle, cancelPending, recordRefund, refundOrder };
