const express = require("express");
const usersController = require("../controllers/users.controller");

module.exports = ({ verifyToken, getDb }) => {
  const router = express.Router();
  const { verifyChef } = usersController(getDb);
  const {
    placeOrder,
    getMyOrders,
    getChefOrderRequests,
    updateOrderStatus,
    cancelOrder,
  } = require("../controllers/orders.controller")(getDb);

  router.post("/", verifyToken, placeOrder);
  router.get("/my-orders", verifyToken, getMyOrders);
  router.patch("/cancel/:id", verifyToken, cancelOrder);
  router.get("/chef-requests", verifyToken, verifyChef, getChefOrderRequests);
  router.patch("/:id/status", verifyToken, verifyChef, updateOrderStatus);

  return router;
};
