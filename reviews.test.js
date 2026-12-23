const test = require("node:test");
const assert = require("node:assert/strict");
const { purchased, parseReview, present } = require("./review-data");
const review = { foodId: "meal", reviewerEmail: "customer@example.org", reviewerUid: "buyer" };
const order = { userUid: "buyer", userEmail: review.reviewerEmail, status: "delivered", payment: { status: "paid" }, mealId: "meal" };

test("purchase badge requires matching buyer, delivery, payment and single or cart dish", () => {
  assert(purchased(review, [order]));
  assert(purchased({ mealId: "meal", reviewerEmail: order.userEmail }, [{ ...order, items: [{ mealId: "meal" }] }]));
  for (const change of [{ userUid: "someone" }, { status: "pending" }, { payment: { status: "refunded" } },
    { items: [{ mealId: "other" }] }]) assert(!purchased(review, [{ ...order, ...change }]));
});

test("review payload cannot set votes, moderation, replies or verified status", () => {
  const valid = { rating: 4, comment: "Nice" };
  assert.deepEqual(parseReview({ ...valid, verified: true, helpfulBy: ["a"], reply: "x", hidden: true }), valid);
  for (const photos of ["url", ["bad"], Array(4).fill("data:image/jpeg;base64,")]) {
    assert.equal(parseReview({ ...valid, photos }), null);
  }
  assert.equal(parseReview({ ...valid, comment: "  " }), null);
});

test("public output omits personal and moderation data and hidden replies", async () => {
  const [row] = await present({}, [{ ...review, reviewerName: review.reviewerEmail,
    helpfulBy: ["private-id"], replyHidden: true, reply: { text: "secret" }, moderation: [{}] }]);
  assert.equal(row.helpfulCount, 1);
  assert.equal(row.reply, null);
  assert.doesNotMatch(JSON.stringify(row), /private-id|secret|customer@|reviewerUid|moderation/);
});
