const express = require("express");

const usersControllerFactory = require("../controllers/users.controller");
const adminControllerFactory = require("../controllers/admin.controller");

module.exports = ({ verifyToken, getDb }) => {
  const router = express.Router();

  const { verifyAdmin } = usersControllerFactory(getDb);

  const {
    getAllUsers,
    updateUserRole,
    updateUserStatus,
    submitRoleRequest,
    processRoleRequest,
    getPlatformStats,
    getAllRequests,
  } = adminControllerFactory(getDb);

  router.post("/request", verifyToken, submitRoleRequest);

  router.get("/stats", verifyToken, verifyAdmin, getPlatformStats);

  router.get("/users", verifyToken, verifyAdmin, getAllUsers);
  router.patch("/user/:uid/role", verifyToken, verifyAdmin, updateUserRole);
  router.patch("/user/:uid/status", verifyToken, verifyAdmin, updateUserStatus);

  router.get("/requests", verifyToken, verifyAdmin, getAllRequests);
  router.patch(
    "/request/:id/process",
    verifyToken,
    verifyAdmin,
    processRoleRequest
  );

  return router;
};
