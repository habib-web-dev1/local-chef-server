const { createHash } = require("node:crypto");
const { Router } = require("express");

function keys() {
  try {
    const { publicKey, privateKey } = JSON.parse(process.env.VAPID_KEYS);
    if (publicKey && privateKey) return { publicKey, privateKey, subject: "https://local-chef-client.vercel.app/contact" };
  } catch { /* Local development without VAPID is supported. */ }
}

function validSubscription(sub) {
  if (typeof sub?.endpoint !== "string" || sub.endpoint.length > 2048 ||
      typeof sub.keys?.p256dh !== "string" || typeof sub.keys.auth !== "string" ||
      !/^[A-Za-z0-9_-]{87}$/.test(sub.keys.p256dh) || !/^[A-Za-z0-9_-]{22}$/.test(sub.keys.auth)) return false;
  try {
    const url = new URL(sub.endpoint);
    const providers = ["fcm.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com"];
    return url.protocol === "https:" && !url.username && !url.password && !url.port && url.pathname.length > 1 &&
      (providers.includes(url.hostname) || url.hostname.endsWith(".notify.windows.com") || url.hostname.endsWith(".push.apple.com"));
  } catch { return false; }
}
const keyFor = endpoint => createHash("sha256").update(endpoint).digest("hex");

async function deliver(db, uid, audience, category, path, id, send) {
  const vapidDetails = keys();
  if (!vapidDetails || !db.pushDevices) return;
  const owner = await db.users.findOne({ uid, status: "active", ...(audience === "personal" ? {} : { role: audience }) },
    { projection: { _id: 1 } });
  if (!owner) return;
  const devices = await db.pushDevices.find({ uid }).sort({ updatedAt: -1 }).limit(10).toArray();
  if (!devices.length) return;
  send ||= (await import("web-push")).sendNotification;
  await Promise.all(devices.map(async device => {
    try {
      await send(device.subscription, JSON.stringify({ category, path, id }), { TTL: 1800, timeout: 4000, vapidDetails });
    } catch (error) {
      if ([404,410].includes(error.statusCode)) {
        await db.pushDevices.deleteOne({ _id: device._id, uid, updatedAt: device.updatedAt });
      } else console.error("Push delivery failed", error.statusCode || error.name);
    }
  }));
}

function routes({ verifyToken, getDb }) {
  const router = Router();
  router.use(verifyToken, (_req,res,next) => {
    res.set("Cache-Control", "private, no-store");
    next();
  });
  router.get("/", (req,res) => res.send({ publicKey: keys()?.publicKey || null }));
  router.post("/", async (req,res) => {
    if (!keys()) return res.sendStatus(503);
    if (!validSubscription(req.body)) return res.sendStatus(400);
    const { endpoint, keys: { p256dh, auth } } = req.body;
    const subscription = { endpoint, keys: { p256dh, auth } };
    const uid = req.user.uid;
    const devices = getDb().pushDevices;
    const _id = keyFor(endpoint);
    const existing = await devices.findOne({ _id });
    if (!existing && await devices.countDocuments({ uid }) >= 10) return res.sendStatus(409);
    if (existing && existing.uid !== uid) return res.sendStatus(409);
    await devices.updateOne({ _id, uid }, { $set: { subscription, updatedAt: new Date() } }, { upsert: true });
    res.sendStatus(204);
  });
  router.delete("/", async (req,res) => {
    if (typeof req.body?.endpoint !== "string") return res.sendStatus(400);
    await getDb().pushDevices.deleteOne({ _id: keyFor(req.body.endpoint), uid: req.user.uid });
    res.sendStatus(204);
  });
  return router;
}
module.exports = { routes, validSubscription, deliver };
