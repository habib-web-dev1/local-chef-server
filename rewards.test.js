const test = require("node:test");
const assert = require("node:assert/strict");
const { normalize, calculate, allocate } = require("./rewards");
const { stripeLines } = require("./cart");
const { entry } = require("./routes/finance.route");

const state = { first: true, balance: 1000, used: [] };
const groups = [{ subtotal: 8, totalPrice: 10 }, { subtotal: 12, totalPrice: 14 }];
const offer = { percent: 20, active: true, expiresAt: new Date(Date.now() + 60000), minCents: 1500 };
const price = (input, coupon, cash = true) => calculate(groups, state, normalize(input), coupon, cash);

test("first order cap, Stripe minimum, delivery exclusions and points limit", () => {
  assert.equal(price({}).total, 22);
  assert.equal(calculate([{ subtotal: 100, totalPrice: 110 }], state, {}, null, true).discount, 500);
  assert.equal(calculate([{ subtotal: 0.5, totalPrice: 0.5 }], state, {}, null, true).total, 0.5);
  assert.equal(price({ coupon: "SAVE", redeem: true }, offer).total, 16);
  assert.equal(price({ coupon: "SAVE", redeem: true }, offer).points, 400);
  assert.throws(() => price({ redeem: true }, null, false), /cash/);
  assert.throws(() => price({ referral: "REF" }, null, false), /cash/);
  assert.throws(() => calculate(groups, { ...state, first: false }, { referral: "REF" }, null, true), /first/);
});

test("reject expired, paused, used, malformed and below-minimum coupons", () => {
  for (const changes of [{ expiresAt: new Date(0) }, { active: false }, { minCents: 2001 }]) {
    assert.throws(() => price({ coupon: "SAVE" }, { ...offer, ...changes }), RangeError);
  }
  assert.throws(() => calculate(groups, { ...state, used: ["SAVE"] }, { coupon: "SAVE" }, offer, true), RangeError);
  assert.throws(() => price({ coupon: "SAVE" }, { ...offer, percent: 5 }), /saves more/);
  for (const input of [null, [], { coupon: [] }, { referral: {} }, { redeem: "true" }, { coupon: "$abc" }]) {
    assert.throws(() => normalize(input), RangeError);
  }
});

test("kitchen allocations, Stripe lines, refunds and commissions agree to the cent", () => {
  const weights = [101, 201, 599, 1207];
  for (let i = 0; i <= 2000; i++) {
    const values = allocate(i, weights);
    assert.equal(values.reduce((a,b) => a + b), i);
    assert.ok(values.every((v,j) => v >= 0 && v <= weights[j]));
  }
  const result = price({ coupon: "SAVE" }, offer, false);
  const orders = result.parts.map(p => ({
    totalPrice: p.total, rewards: p.rewards, items: [{ quantity: 1, mealName: "Soup" }],
    deliveryFee: 2, status: "delivered", payment: { status: "paid" }, commissionBps: 1000,
  }));
  assert.equal(stripeLines(orders).reduce((s,l) => s+l.price_data.unit_amount*l.quantity, 0), result.total*100);
  assert.equal(orders.reduce((s,o) => s+entry(o).fee, 0), 160);
  assert.equal(orders.reduce((s,o) => s+entry(o).net, 0), 1840);
});
