const newsletterMail = require("../newsletter-mail");
const express = require("express");
const { createHash, randomBytes } = require("node:crypto");

const hash = value => createHash("sha256").update(value).digest("hex");
const clean = value => typeof value === "string" ? value.trim() : "";
const categories = ["general", "order", "chef", "technical", "billing", "feedback"];
const line = (value, max) => value && value.length <= max && !/[\r\n\0]/.test(value);

module.exports = function emailRoutes(db, env = process.env, request = fetch, createTransport) {
  const gmail = newsletterMail(env, createTransport);
  const router = express.Router();
  const records = db.collection("emailRequests");
  let index;
  const ready = () => index ??= records.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 })
    .catch(error => { index = undefined; throw error; });

  async function resend(path, payload, key) {
    const response = await request("https://api.resend.com/" + path, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + env.RESEND_API_KEY,
        "Content-Type": "application/json",
        ...(key ? { "Idempotency-Key": key } : {}),
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok || !(await response.json()).id) throw new Error("Provider rejected request");
  }

  async function allowed(identity, limit) {
    const hour = Math.floor(Date.now() / 3600000);
    const counter = await records.findOneAndUpdate(
      { _id: "limit:" + hash(identity + ":" + hour) },
      { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date((hour + 1) * 3600000) } },
      { upsert: true, returnDocument: "after" }
    );
    return counter.count <= limit;
  }

  router.post(["/contact", "/subscribe"], async (req, res) => {
    const contact = req.path === "/contact";
    const body = req.body || {};
    const email = clean(body.email).toLowerCase();
    const [name, category, subject, message] =
      [body.name, body.category, body.subject, body.message].map(clean);
    if (email.length > 254 || !/^[a-z0-9._%+'-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(email) ||
      (contact && (!line(name, 100) || !line(subject, 150) ||
        !categories.includes(category) || !message || message.length > 4000))) {
      return res.sendStatus(400);
    }
    // Resend still stores confirmed contacts, even when Gmail sends the link.
    const readyToSend = contact ? env.EMAIL_FROM && env.CONTACT_TO : gmail?.ready ?? env.EMAIL_FROM;
    if (!env.RESEND_API_KEY || !readyToSend) {
      return res.sendStatus(503);
    }
    try {
      await ready();
      const ip = env.VERCEL ? req.get("x-vercel-forwarded-for") || req.ip : req.ip;
      if (!await allowed("ip:" + ip, 15) || !await allowed(req.path + email, 3)) {
        return res.sendStatus(429);
      }
      if (contact) {
        const payload = {
          from: env.EMAIL_FROM, to: [env.CONTACT_TO], reply_to: email,
          subject: "[LocalChef " + category + "] " + subject,
          text: ["From: " + name, "Reply to: " + email, "", message].join("\n"),
        };
        await resend("emails", payload, hash(JSON.stringify(payload) + Math.floor(Date.now() / 60000)));
      } else {
        const token = randomBytes(32).toString("hex");
        const origin = new URL(env.CLIENT_URL || "https://local-chef-client.vercel.app").origin;
        const link = origin + "/newsletter/confirm#" + token;
        await records.insertOne({ _id: hash(token), email, expiresAt: new Date(Date.now() + 86400000) });
        const message = {
          subject: "Confirm your LocalChef newsletter subscription",
          text: "To receive meal updates, open this link and confirm within 24 hours:\n\n" +
            link + "\n\nIf you didn't request this, ignore this email.",
        };
        if (gmail) await gmail.send(email, message);
        else await resend("emails", { from: env.EMAIL_FROM, to: [email], ...message }, hash(token));
      }
      res.sendStatus(202);
    } catch {
      res.sendStatus(502);
    }
  });

  router.post("/confirm", async (req, res) => {
    const token = clean(req.body?.token);
    if (!/^[a-f0-9]{64}$/.test(token)) return res.sendStatus(400);
    if (!env.RESEND_API_KEY) return res.sendStatus(503);
    try {
      const filter = { _id: hash(token), expiresAt: { $gt: new Date() } };
      const pending = await records.findOne(filter);
      if (!pending) return res.sendStatus(410);
      // Never override an existing contact's unsubscribe preference.
      await resend("contacts", { email: pending.email });
      await records.deleteOne(filter);
      res.sendStatus(200);
    } catch {
      res.sendStatus(502);
    }
  });
  return router;
};
