// routes/auth.route.js
const router = require("express").Router();
const jwt = require("jsonwebtoken");

router.post("/jwt", async (req, res) => {
  const user = req.body;
  const token = jwt.sign(user, process.env.ACCESS_TOKEN_SECRET, {
    expiresIn: "1h",
  });

  res
    .cookie("token", token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: process.env.NODE_ENV === "production" ? "none" : "lax",
    })
    .send({ success: true });
});

// Also add a logout route to clear the cookie
router.post("/logout", async (req, res) => {
  res.clearCookie("token", { maxAge: 0 }).send({ success: true });
});

module.exports = router;
