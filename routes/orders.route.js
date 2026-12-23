// local-chef-server/routes/orders.route.js (CORRECTED STRUCTURE)

const express = require("express");
// Need access to the users controller setup function to get verifyChef
const usersController = require("../controllers/users.controller");

// The module must accept the required dependencies: verifyToken and getDb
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
  router.get("/:id/receipt", verifyToken, require("../receipt").receipt(getDb));
  router.get("/my-orders", verifyToken, getMyOrders);

  // NEW: Specific route for users to cancel their own order
  // Note: No verifyChef here!
  router.patch("/cancel/:id", verifyToken, cancelOrder);

  router.get("/chef-requests", verifyToken, verifyChef, getChefOrderRequests);
  router.patch("/:id/status", verifyToken, verifyChef, updateOrderStatus);

  return router;
};
