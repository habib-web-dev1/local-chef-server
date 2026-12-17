// Only Firebase verifies the identity. Roles and status always come from MongoDB.
function authentication(getDb, verifyIdToken) {
  async function identify(req, res, next) {
    const bearer = /^Bearer ([^\s]+)$/i.exec(req.headers.authorization || "");
    if (!bearer) return res.status(401).send({ message: "Sign in required" });

    let claims;
    try {
      claims = await verifyIdToken(bearer[1]);
    } catch {
      return res.status(401).send({ message: "Invalid or expired sign-in" });
    }
    const { uid, email, name, picture } = claims;
    if (typeof uid !== "string" || !uid || typeof email !== "string" || !email) {
      return res.status(401).send({ message: "Account identity is incomplete" });
    }
    req.user = { uid, email, name, displayName: name, image: picture };
    next();
  }

  async function loadAccount(req, res, next) {
    const { uid, email } = req.user;
    const account = await getDb().users.findOne({ uid, email });
    if (!account || account.status !== "active" ||
        !["user", "chef", "admin"].includes(account.role)) {
      return res.status(403).send({ message: "Account access denied" });
    }
    req.dbUser = account;
    req.user.displayName = account.displayName;
    next();
  }

  // First sign-in only. Never reassign an existing email, UID or role.
  async function provision(req, res, next) {
    const { users } = getDb();
    const { uid, email, name, image } = req.user;
    const existing = await users.findOne({ $or: [{ uid }, { email }] });
    if (!existing) {
      await users.updateOne({ uid, email }, {
        $setOnInsert: {
          uid, email, displayName: name || "", photoURL: image || "",
          role: "user", status: "active", createdAt: new Date(),
        },
      }, { upsert: true });
    }
    return loadAccount(req, res, next);
  }

  return { verifyToken: [identify, loadAccount], signIn: [identify, provision] };
}

function requireRole(role) {
  return (req, res, next) => {
    if (req.dbUser?.role !== role || req.dbUser.status !== "active") {
      return res.status(403).send({ message: "Insufficient permissions" });
    }
    next();
  };
}

module.exports = { authentication, requireRole };
