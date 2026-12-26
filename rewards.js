const { randomBytes } = require("node:crypto");
const cents = n => Math.round(n * 100);
const bonus = 100;
const minimum = 500;
const codePattern = /^[A-Z0-9_-]{3,24}$/;

function normalize(input = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new RangeError("Invalid rewards selection.");
  const { coupon = "", referral = "", redeem = false } = input;
  if (typeof redeem !== "boolean" || [coupon, referral].some(v =>
    typeof v !== "string" || (v && !codePattern.test(v.trim().toUpperCase())))) {
    throw new RangeError("Check the coupon or referral code.");
  }
  return { coupon: coupon.trim().toUpperCase(), referral: referral.trim().toUpperCase(), redeem };
}

// Serialize checkouts for an account, including concurrent requests from other devices.
async function account(db, user, session) {
  const options = { session };
  if (!session) {
    const existing = await db.rewardAccounts.findOne({ _id: user.uid });
    if (existing) return existing;
  }
  return db.rewardAccounts.findOneAndUpdate({ _id: user.uid }, {
    $setOnInsert: { code: randomBytes(8).toString("hex").toUpperCase() },
    ...(session && { $inc: { version: 1 } }),
  }, { ...options, returnDocument: "after", upsert: true });
}

// Derive balances from immutable order allocations. Cancelled orders automatically
// release reservations, and repeated delivery notifications cannot award twice.
async function wallet(db, user, method, session) {
  const owner = await account(db, user, session);
  const rows = await db.orders.find({
    $or: [{ userUid: user.uid }, { userUid: null, userEmail: user.email }],
    status: { $ne: "cancelled" },
  }, { session, projection: { rewards: 1, checkoutId: 1, status: 1, "payment.method": 1, "payment.status": 1 } }).toArray();
  const used = new Set(), referred = new Map();
  let earned = 0, spent = 0;
  for (const row of rows) {
    const r = row.rewards;
    if (!r) continue;
    if (r.coupon && row.payment?.method === method) used.add(r.coupon);
    if (row.payment?.method !== "cod") continue;
    spent += r.points;
    if (row.status !== "delivered" || row.payment.status !== "paid") continue;
    earned += Math.floor(r.foodCents / 100);
    if (r.referral) referred.set(row.checkoutId, (referred.get(row.checkoutId) || 0) + r.foodCents);
  }
  const friends = await db.orders.aggregate([
    { $match: { "rewards.referral": owner.code, "payment.method": "cod", status: "delivered", "payment.status": "paid" } },
    { $group: { _id: "$checkoutId", amount: { $sum: "$rewards.foodCents" } } },
    { $match: { amount: { $gte: minimum } } }, { $count: "count" },
  ], { session }).toArray();
  const referrals = friends[0]?.count || 0;
  const referralPoints = bonus * (referrals + [...referred.values()].filter(n => n >= minimum).length);
  const first = !rows.some(row => !row.payment?.method || row.payment.method === method);
  return { code: owner.code, earned, spent, referrals, referralPoints,
    balance: earned + referralPoints - spent, first, used: [...used] };
}

function allocate(amount, weights) {
  let remaining = weights.reduce((a,b) => a + b, 0);
  return weights.map(weight => {
    const share = remaining ? Math.round(amount * weight / remaining) : 0;
    remaining -= weight;
    amount -= share;
    return share;
  });
}

function calculate(groups, state, input, offer, cash) {
  const weights = groups.map(g => cents(g.subtotal));
  const food = weights.reduce((a,b) => a+b, 0);
  const gross = groups.reduce((sum,g) => sum + cents(g.totalPrice), 0);
  if (input.coupon && (!offer?.active || offer.expiresAt <= new Date() || state.used.includes(input.coupon))) {
    throw new RangeError("Coupon unavailable, expired or already used.");
  }
  if (offer && food < offer.minCents) throw new RangeError("Coupon requires $" + (offer.minCents / 100).toFixed(2) + " in meals.");
  if (!cash && (input.redeem || input.referral)) throw new RangeError("Referrals and points require cash on delivery.");
  const first = state.first && !offer;
  const percent = offer?.percent || (first ? 10 : 0);
  const discount = Math.min(Math.round(food * percent / 100), first ? 500 : Infinity, gross - 50);
  if (offer && discount === 0) throw new RangeError("This order is too small to use a coupon.");
  if (offer && state.first && discount < Math.min(Math.round(food / 10), 500, gross - 50)) {
    throw new RangeError("Your first-order discount saves more. Reset the coupon to use it.");
  }
  const points = input.redeem ? Math.min(state.balance, Math.floor((food - discount) / 4), gross - discount - 50) : 0;
  if (input.redeem && points <= 0) throw new RangeError("No points available for this purchase.");
  if (input.referral && (!state.first || food - discount - points < minimum)) {
    throw new RangeError("Referrals need a first cash order with at least $5 in meals after discounts.");
  }
  const shares = allocate(discount, weights);
  const redeemed = allocate(points, weights.map((n,i) => n - shares[i]));
  const parts = groups.map((g,i) => ({
    chefUid: g.chefUid, total: (cents(g.totalPrice) - shares[i] - redeemed[i]) / 100,
    rewards: { first, coupon: input.coupon, percent, discount: shares[i], referral: input.referral,
      points: redeemed[i], foodCents: weights[i] - shares[i] - redeemed[i] },
  }));
  return { total: (gross - discount - points) / 100, discount, first, percent, points, balance: state.balance,
    canRefer: state.first && cash, parts };
}

async function price(db, user, groups, method, input, session) {
  const state = await wallet(db, user, method, session);
  const offer = input.coupon ? await db.coupons.findOne({ _id: input.coupon }, { session }) : null;
  if (input.referral) {
    const inviter = await db.rewardAccounts.findOne({ code: input.referral }, { session });
    if (!inviter || inviter._id === user.uid || groups.some(g => g.chefUid === inviter._id)) {
      throw new RangeError("Use another customer's valid referral code.");
    }
  }
  return calculate(groups, state, input, offer, method === "cod");
}
module.exports = { normalize, wallet, price, calculate, allocate, codePattern, account };
