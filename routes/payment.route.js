const express = require("express");

module.exports = ({ verifyToken, getDb }) => {
  const router = express.Router();
  const { createCheckoutSession, updateOrderPaymentStatus } =
    require("../controllers/payment.controller")(getDb);

  router.post("/create-checkout-session", verifyToken, createCheckoutSession);
  router.patch("/update-order", verifyToken, updateOrderPaymentStatus);
  return router;
};
