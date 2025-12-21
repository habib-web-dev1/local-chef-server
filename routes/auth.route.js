const router = require("express").Router();
const jwt = require("jsonwebtoken");

const COOKIE_OPTIONS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: process.env.NODE_ENV === "production" ? "none" : "lax",
  maxAge: 7 * 24 * 60 * 60 * 1000,
};

router.post("/jwt", async (req, res) => {
  try {
    const user = req.body;
    const token = jwt.sign(user, process.env.ACCESS_TOKEN_SECRET, {
      expiresIn: "7d",
    });

    res.cookie("token", token, COOKIE_OPTIONS).send({ success: true });
  } catch (error) {
    console.error("JWT Error:", error);
    res.status(500).send({ success: false, message: error.message });
  }
});

router.post("/logout", async (req, res) => {
  try {
    res.clearCookie("token", COOKIE_OPTIONS).send({ success: true });
  } catch (error) {
    console.error("Logout Error:", error);
    res.status(500).send({ success: false, message: error.message });
  }
});

module.exports = router;
