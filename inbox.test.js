const test = require("node:test");
const assert = require("node:assert/strict");
const { MongoClient, ObjectId } = require("mongodb");
const express = require("express");
const webpush = require("web-push");
const push = require("./push");
const { send, orderEvent } = require("./notifications");

test("push endpoint restrictions, encrypted payload, private data and expired device cleanup", async () => {
  const keys = webpush.generateVAPIDKeys();
  process.env.VAPID_KEYS = JSON.stringify(keys);
  const sub = { endpoint: "https://fcm.googleapis.com/test-only", keys: {
    p256dh: webpush.generateVAPIDKeys().publicKey, auth: require("node:crypto").randomBytes(16).toString("base64url"),
  } };
  assert.equal(push.validSubscription(sub), true);
  for (const endpoint of ["https://localhost/a", "http://fcm.googleapis.com/x", "https://example.com/a", "https://fcm.googleapis.com:999/a"]) {
    assert.equal(push.validSubscription({ ...sub, endpoint }), false);
  }
  let deleted;
  const db = { users: { findOne: async () => ({}) }, pushDevices: {
    find: () => ({ sort: () => ({ limit: () => ({ toArray: async () => [{ _id: "test", subscription: sub }] }) }) }),
    deleteOne: filter => { deleted = filter; },
  } };
  let request, payload;
  await push.deliver(db, "buyer", "personal", "messages", "/dashboard/messages", "test", async (s, data, options) => {
    payload = JSON.parse(data);
    request = webpush.generateRequestDetails(s, data, options);
    throw Object.assign(new Error(), { statusCode: 410 });
  });
  assert.deepEqual(Object.keys(payload), ["category","path","id"]);
  assert.equal(request.headers["Content-Encoding"], "aes128gcm");
  assert.equal(deleted.uid, "buyer");
  delete process.env.VAPID_KEYS;
});

test("private chat, ticket workflow, device ownership and authenticated order stream", {
  skip: !process.env.TEST_INBOX_DB, timeout: 60000,
}, async t => {
  require("dotenv").config({ quiet: true });
  const client = new MongoClient(process.env.DATABASE_URI, { serverApi: { version: "1", strict: true } });
  const db = client.db("qa_inbox_" + new ObjectId());
  const data = { client, ObjectId };
  for (const name of ["users","threads","messages","notifications","orders","pushDevices"]) data[name] = db.collection(name);
  t.after(async () => { try { await db.dropDatabase(); } finally { await client.close(); } });
  const accounts = ["buyer", "chef", "other", "admin"].map(uid => ({ _id: new ObjectId(), uid,
    email: uid + "@example.com", status: "active", role: ["buyer", "other"].includes(uid) ? "user" : uid }));
  await data.users.insertMany(accounts);
  const order = { _id: new ObjectId(), userUid: "buyer", chefUid: "chef", mealName: "Meal" };
  await data.orders.insertOne(order);
  const orderId = String(order._id);
  const app = express();
  app.use(express.json());
  const verifyToken = (req,res,next) => {
    req.dbUser = req.user = accounts.find(a => a.uid === req.get("actor"));
    if (!req.user) return res.sendStatus(401);
    next();
  };
  const getDb = () => data;
  app.use("/inbox", require("./routes/inbox.route")({ getDb, verifyToken }));
  app.use("/push", push.routes({ getDb, verifyToken }));
  app.get("/live", verifyToken, require("./live")(getDb));
  const server = app.listen(0,"127.0.0.1");
  await require("events").once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = "http://127.0.0.1:" + server.address().port;
  async function call(actor, path, status = 200, body, method = body ? "POST" : "GET") {
    const res = await fetch(url + path, { headers: { actor, "content-type": "application/json" },
      method, body: JSON.stringify(body) });
    assert.equal(res.status, status, actor + " " + method + " " + path + " returned " + res.status);
    return res.headers.get("content-type")?.includes("application/json") ? res.json() : null;
  }
  const chat = "/inbox/chats", desk = "/inbox/desk", tickets = "/inbox/tickets";
  await call("unknown", chat, 401);
  await call("chef", desk, 403);
  await call("other", chat, 404, { orderId, text: "Wrong owner" });
  await call("buyer", chat, 400, { orderId, text: " " });
  await call("buyer", chat, 400, { orderId, text: "a".repeat(2001) });
  await call("chef", chat, 409, { storeId: String(accounts[1]._id), text: "Self" });
  const { id } = await call("buyer", chat, 201, { orderId, text: "Private message" });
  const path = chat + "/" + id;
  assert.equal((await call("buyer", chat + "/context?order=" + orderId)).id, id);
  await call("other", chat + "/context?order=" + orderId, 404);
  for (const outsider of ["other","admin"]) {
    await call(outsider, path, 404);
    await call(outsider, path, 404, { text: "No access" });
    assert.equal((await call(outsider, chat)).items.length,0);
  }
  const first = await call("chef", path);
  assert.equal(first.unread,true);
  assert.equal(first.messages[0].text,"Private message");
  assert.equal(first.messages[0].author, undefined);
  await call("chef",path+"/seen",204,{count:1},"PATCH");
  assert.equal((await call("chef",path)).unread,false);
  await Promise.all(["Ready","Soon"].map(text => call("chef",path,200,{text})));
  assert.deepEqual((await call("buyer",path)).messages.map(m=>m.seq),[1,2,3]);
  assert.equal((await call("buyer",path+"?before=2")).messages.length,1);
  const direct = await call("buyer",chat,201,{storeId:String(accounts[1]._id), text:"Menu question"});
  assert.equal((await call("buyer",chat + "/context?store=" + accounts[1]._id)).id,direct.id);
  const ticket = await call("buyer",tickets,201,{ subject:"Wrong meal", text:"Help", orderId });
  const owner = tickets+"/"+ticket.id, admin = desk+"/"+ticket.id;
  await call("other",owner,404);
  await call("chef",owner,404);
  await call("admin",desk+"/"+id,404);
  await call("admin",admin,200,{text:"Checking"});
  await call("admin",admin,200,{status:"resolved"},"PATCH");
  await call("buyer",owner,409,{text:"Reply"});
  await call("buyer",owner,200,{status:"open"},"PATCH");
  assert.equal((await call("admin",desk+"?status=open")).items.length,1);
  assert.equal(await data.notifications.countDocuments({message:/Private message/}),0);
  const stream = await fetch(url+"/live",{headers:{actor:"buyer"},signal:AbortSignal.timeout(12000)});
  const reader = stream.body.getReader();
  await reader.read();
  await send(data,"other","test","support","Other","Test","support");
  await orderEvent(data,order,"accepted");
  const event = new TextDecoder().decode((await reader.read()).value);
  await reader.cancel();
  assert.match(event,/data: "orders"/);
  process.env.VAPID_KEYS=JSON.stringify(webpush.generateVAPIDKeys());
  const sub = { endpoint:"https://fcm.googleapis.com/test",keys:{
    p256dh:webpush.generateVAPIDKeys().publicKey,auth:require("node:crypto").randomBytes(16).toString("base64url") } };
  assert.equal((await call("buyer","/push")).privateKey,undefined);
  await call("buyer","/push",204,sub);
  await call("other","/push",409,sub);
  await call("other","/push",204,sub,"DELETE");
  assert.equal(await data.pushDevices.countDocuments(),1);
  await call("buyer","/push",204,sub,"DELETE");
  assert.equal(await data.pushDevices.countDocuments(),0);
});
