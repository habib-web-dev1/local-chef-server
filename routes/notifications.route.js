const express = require("express");
const { scope, defaults, categories, optional } = require("../notifications");

module.exports = ({ verifyToken, getDb }) => {
  const router = express.Router();
  router.use(verifyToken, (req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    next();
  });

  router.get("/", async (req, res) => {
    const { notifications } = getDb();
    const { filter = "all" } = req.query;
    const page = Number(req.query.page || 1);
    if (!["all", "unread", ...categories].includes(filter) ||
      !Number.isSafeInteger(page) || page < 1 || page > 100000) return res.sendStatus(400);
    const size = req.query.preview === "1" ? 5 : 15;
    const owner = scope(req.dbUser);
    const query = { ...owner };
    if (filter === "unread") query.read = false;
    else if (filter !== "all") query.category = filter;
    const [rows, unread] = await Promise.all([
      notifications.find(query, { projection: { uid: 0, audience: 0, dismissed: 0 } })
        .sort({ createdAt: -1, _id: -1 }).skip((page - 1) * size).limit(size + 1).toArray(),
      notifications.countDocuments({ ...owner, read: false }),
    ]);
    res.send({ items: rows.slice(0, size), more: rows.length > size, unread, role: req.dbUser.role,
      preferences: { ...defaults, ...req.dbUser.notificationPreferences } });
  });

  router.patch("/preferences", async (req, res) => {
    const { category, enabled } = req.body || {};
    if (!optional.includes(category) || typeof enabled !== "boolean") return res.sendStatus(400);
    await getDb().users.updateOne({ uid: req.user.uid },
      { $set: { ["notificationPreferences." + category]: enabled } });
    res.send({ success: true });
  });

  router.patch("/read-all", async (req, res) => {
    await getDb().notifications.updateMany({ ...scope(req.dbUser), read: false }, { $set: { read: true } });
    res.send({ success: true });
  });

  router.patch("/:id", async (req, res) => {
    const action = req.body?.action;
    if (!/^[a-f0-9]{64}$/.test(req.params.id) ||
      !["read", "unread", "dismiss"].includes(action)) return res.sendStatus(400);
    const result = await getDb().notifications.updateOne({ ...scope(req.dbUser), _id: req.params.id },
      { $set: action === "dismiss" ? { dismissed: true } : { read: action === "read" } });
    if (!result.matchedCount) return res.sendStatus(404);
    res.send({ success: true });
  });
  return router;
};
