// routes/auth.route.js
const router = require("express").Router();
const jwt = require("jsonwebtoken");

// --- Generate JWT ---
router.post("/jwt", async (req, res) => {
  const user = req.body;

  // 1. Create the token
  const token = jwt.sign(user, process.env.ACCESS_TOKEN_SECRET, {
    expiresIn: "1h",
  });

  // ✅ 2. Send the token in the response body
  // Frontend will receive this and do: localStorage.setItem('access-token', res.data.token)
  res.send({
    success: true,
    token,
  });
});

// --- Logout ---
// For LocalStorage, the server doesn't "clear" anything.
// We just send a success response so the frontend knows to proceed with its local cleanup.
router.post("/logout", async (req, res) => {
  // ✅ 3. No more res.clearCookie()
  res.send({
    success: true,
    message: "Logged out successfully",
  });
});

module.exports = router;
