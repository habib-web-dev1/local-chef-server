const express = require("express");
const { ObjectId } = require("mongodb");
const { send, admins, notify } = require("../notifications");
const valid = id => typeof id === "string" && /^[a-f0-9]{24}$/.test(id);
const clean = (value, limit) => typeof value === "string" && value.length <= limit && value.trim();

function access(box, user) {
  if (box === "desk" && user.role === "admin") return { kind: "ticket" };
  if (box === "tickets") return { kind: "ticket", owner: user.uid };
  if (box === "chats") return { kind: "chat", $or: [{ owner: user.uid },
    ...(user.role === "chef" ? [{ chef: user.uid }] : [])] };
  return null;
}

function view(row, user, desk) {
  const owner = !desk && row.owner === user.uid;
  return {
    _id: row._id, subject: row.subject, status: row.status, orderId: row.orderId,
    updatedAt: row.updatedAt, count: row.count, preview: row.preview,
    name: owner ? row.chefName || "LocalChef support" : row.ownerName,
    unread: row.lastSide !== (owner ? "owner" : "staff") && row.seen !== row.count,
  };
}

async function alertParty(db, thread, fromOwner, action) {
  const ticket = thread.kind === "ticket";
  const path = (ticket ? (fromOwner ? "support-desk" : "support") : "messages") + "?id=" + thread._id;
  const event = ["thread/" + thread._id + "/" + thread.count, ticket ? "support" : "messages",
    ticket ? "Support ticket " + action : "New message",
    ticket ? "Ticket #" + String(thread._id).slice(-8) : "Open your conversation to read the message.", path];
  if (fromOwner && ticket) return admins(db, ...event);
  return send(db, fromOwner ? thread.chef : thread.owner, ...event, fromOwner ? "chef" : "personal");
}

module.exports = ({ verifyToken, getDb }) => {
  const router = express.Router();
  router.use("/:box", verifyToken, (req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    req.scope = access(req.params.box, req.dbUser);
    if (!req.scope) return res.sendStatus(403);
    req.desk = req.params.box === "desk";
    next();
  });

  router.get("/:box", async (req, res) => {
    const page = Number(req.query.page || 1);
    if (!Number.isInteger(page) || page < 1 || page > 10000) return res.sendStatus(400);
    const filter = { ...req.scope };
    if (req.query.status) {
      if (!["open","resolved"].includes(req.query.status)) return res.sendStatus(400);
      filter.status = req.query.status;
    }
    const rows = await getDb().threads.find(filter).sort({ updatedAt: -1, _id: -1 })
      .skip((page-1)*20).limit(21).toArray();
    res.send({ items: rows.slice(0,20).map(row => view(row, req.user, req.desk)), more: rows.length > 20 });
  });

  // Resolve only the current buyer's own conversation, never a supplied participant UID.
  router.get("/chats/context", async (req, res) => {
    const { order, store } = req.query;
    if (!valid(order || store)) return res.sendStatus(400);
    const db = getDb();
    const filter = { owner: req.user.uid, kind: "chat" };
    let name;
    if (order) {
      const row = await db.orders.findOne({ _id: new ObjectId(order),
        $or: [{ userUid: req.user.uid }, { userUid: null, userEmail: req.user.email }] });
      if (!row) return res.sendStatus(404);
      filter.orderId = order;
      name = row.chefName;
    } else {
      const chef = await db.users.findOne({ _id: new ObjectId(store), status: "active", role: "chef" });
      if (!chef?.uid || chef.uid === req.user.uid) return res.sendStatus(404);
      filter.chef = chef.uid;
      filter.orderId = null;
      name = chef.displayName;
    }
    const row = await db.threads.findOne(filter, { sort: { updatedAt: -1 }, projection: { _id: 1 } });
    res.send({ id: row?._id, name: name || "Local chef" });
  });

  router.get("/:box/:id", async (req, res) => {
    const before = Number(req.query.before || Number.MAX_SAFE_INTEGER);
    if (!valid(req.params.id) || !Number.isSafeInteger(before) || before < 1) return res.sendStatus(400);
    const db = getDb();
    const row = await db.threads.findOne({ ...req.scope, _id: new ObjectId(req.params.id) });
    if (!row) return res.sendStatus(404);
    const messages = await db.messages.find({ thread: row._id, seq: { $lt: before } },
      { projection: { text: 1, at: 1, side: 1, seq: 1 } }).sort({ seq: -1 }).limit(41).toArray();
    res.send({ ...view(row, req.user, req.desk), more: messages.length > 40,
      messages: messages.slice(0,40).reverse().map(m => ({ ...m, mine: m.side === (req.desk || row.owner !== req.user.uid ? "staff" : "owner") })) });
  });

  router.patch("/:box/:id/seen", async (req, res) => {
    if (!valid(req.params.id) || !Number.isSafeInteger(req.body?.count)) return res.sendStatus(400);
    const side = req.desk ? "staff" : req.scope.kind === "ticket" ? "owner" : null;
    const filter = { ...req.scope, _id: new ObjectId(req.params.id), count: req.body.count,
      ...(side ? { lastSide: { $ne: side } } : { lastAuthor: { $ne: req.user.uid } }) };
    await getDb().threads.updateOne(filter, { $set: { seen: req.body.count } });
    res.sendStatus(204);
  });

  async function write(req, res) {
    const db = getDb();
    const start = !req.params.id;
    const ticket = req.scope.kind === "ticket";
    const status = req.method === "PATCH" ? req.body?.status : null;
    if (req.method === "PATCH" && (!ticket || !["open","resolved"].includes(status))) return res.sendStatus(400);
    const text = status ? (status === "open" ? "Ticket reopened" : "Ticket resolved") : clean(req.body?.text, 2000);
    if (!text || (!start && !valid(req.params.id))) return res.sendStatus(400);
    const uid = req.user.uid;
    const now = new Date();
    const recent = await db.messages.countDocuments({ author: uid, at: { $gt: new Date(now - 60000) } }, { limit: 30 });
    if (recent >= 30) return res.status(429).send({ message: "Please wait a minute before sending more messages." });
    const id = start ? new ObjectId() : new ObjectId(req.params.id);
    let base;
    if (start) {
      if (req.desk) return res.sendStatus(403);
      const { orderId, storeId } = req.body;
      let order;
      if (orderId) {
        if (!valid(orderId)) return res.sendStatus(400);
        order = await db.orders.findOne({ _id: new ObjectId(orderId),
          $or: [{ userUid: uid }, { userUid: null, userEmail: req.user.email }] });
        if (!order) return res.sendStatus(404);
      }
      base = { _id: id, owner: uid, ownerName: req.dbUser.displayName || "Customer",
        kind: req.scope.kind, createdAt: now, status: "open", ...(order && { orderId }) };
      if (ticket) {
        base.subject = clean(req.body.subject, 120);
        if (!base.subject) return res.sendStatus(400);
      } else {
        if (!order && !valid(storeId)) return res.sendStatus(400);
        const target = order ? (order.chefUid ? { uid: order.chefUid } : { email: order.chefEmail || "" })
          : { _id: new ObjectId(storeId) };
        const chef = await db.users.findOne({ ...target, status: "active", role: "chef" });
        if (!chef?.uid || chef.uid === uid) return res.status(409).send({ message: "Choose another active kitchen." });
        base.chef = chef.uid;
        base.chefName = chef.displayName || "Local chef";
        base.subject = order ? "Order #" + orderId.slice(-8) : "Kitchen enquiry";
      }
    }
    const result = await db.client.withSession(session => session.withTransaction(async () => {
      const current = base || await db.threads.findOne({ ...req.scope, _id: id }, { session });
      if (!current) return { error: 404 };
      if (status ? current.status === status : current.status === "resolved") return { error: 409 };
      const fromOwner = !req.desk && current.owner === uid;
      const fields = { updatedAt: now, lastAuthor: uid, lastSide: fromOwner ? "owner" : "staff",
        preview: text.slice(0,100), count: (current.count || 0) + 1, status: status || "open" };
      const thread = { ...current, ...fields };
      if (base) await db.threads.insertOne(thread, { session });
      else await db.threads.updateOne({ _id: id }, { $set: fields }, { session });
      await db.messages.insertOne({ thread: id, seq: fields.count, at: now, side: fields.lastSide,
        author: uid, text, ...(status && { status }) }, { session });
      return { thread, fromOwner };
    }));
    if (result.error) return res.sendStatus(result.error);
    await notify(db, () => alertParty(db, result.thread, result.fromOwner,
      start ? "opened" : status === "resolved" ? "resolved" : status ? "reopened" : "updated"));
    res.status(start ? 201 : 200).send({ id });
  }
  router.post("/:box", write);
  router.post("/:box/:id", write);
  router.patch("/:box/:id", write);
  return router;
};
module.exports.access = access;
