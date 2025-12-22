const express = require("express");
// 1. Import the factory functions
const usersControllerFactory = require("../controllers/users.controller");
const adminControllerFactory = require("../controllers/admin.controller");

module.exports = ({ verifyToken, getDb }) => {
  const router = express.Router();

  // 2. Initialize controllers with getDb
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

  // --- Routes ---

  // Users submit requests (Requires being logged in, but not necessarily an admin yet)
  router.post("/request", verifyToken, submitRoleRequest);

  // Stats for the Admin Dashboard (Requires Token + Admin Role)
  router.get("/stats", verifyToken, verifyAdmin, getPlatformStats);

  // User Management
  router.get("/users", verifyToken, verifyAdmin, getAllUsers);
  router.patch("/user/:uid/role", verifyToken, verifyAdmin, updateUserRole);
  router.patch("/user/:uid/status", verifyToken, verifyAdmin, updateUserStatus);

  // Request Management
  router.get("/requests", verifyToken, verifyAdmin, getAllRequests);
  router.patch(
    "/request/:id/process",
    verifyToken,
    verifyAdmin,
    processRoleRequest
  );

  return router;
};
