// local-chef-server/controllers/auth.controller.js
const jwt = require("jsonwebtoken");

exports.createJwt = (getDb) => async (req, res) => {
  try {
    const { email, uid } = req.body;
    const db = getDb();

    // 🔍 1. Fetch user to find REAL role
    const userFromDb = await db.users.findOne({ email: email });

    // 🔍 2. DEFINE the role variable (CRITICAL: This must exist before jwt.sign)
    const role = userFromDb?.role || "user";

    // ✅ 3. Now sign the token using the 'role' we just found
    const token = jwt.sign(
      { email, uid, role },
      process.env.ACCESS_TOKEN_SECRET,
      { expiresIn: "7d" }
    );

    // res
    //   .cookie("token", token, {
    //     httpOnly: true,
    //     secure: false,
    //     sameSite: "Lax",
    //   })
    res.send({
      success: true,
      token, // Frontend will catch this and save to localStorage
      role,
    });
  } catch (error) {
    console.error("JWT Error:", error);
    // Send 500 but with a message so we can see what happened
    res.status(500).send({ success: false, message: error.message });
  }
};

exports.clearJwt = (req, res) => {
  res
    .clearCookie("token", {
      httpOnly: true,
      secure: true, // Required for Vercel (HTTPS)
      sameSite: "none", // Required because frontend and backend are different URLs
      maxAge: 3600000,
    })
    .send({ success: true });
};
