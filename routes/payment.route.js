const express = require("express");

module.exports = ({ verifyToken, getDb }) => {
  const router = express.Router();
  const { recoverPayment, createCheckoutSession, updateOrderPaymentStatus } =
    require("../controllers/payment.controller")(getDb);

  router.post("/create-checkout-session", verifyToken, createCheckoutSession);
  router.post("/recover", verifyToken, recoverPayment);
  router.patch("/update-order", verifyToken, updateOrderPaymentStatus);
  return router;
};
