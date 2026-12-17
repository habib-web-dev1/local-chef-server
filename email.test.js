const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const routes = require("./routes/email.route");
const email = "demo@example.test";
const contact = { email, name: "Demo", subject: "Order", category: "order", message: "Hello" };

async function setup(t, configured = true) {
  const sent = [], records = new Map();
  const db = { collection: () => ({
    createIndex: async () => {},
    findOneAndUpdate({ _id }) {
      records.set(_id, (records.get(_id) || 0) + 1);
      return { count: records.get(_id) };
    },
    insertOne: item => records.set(item._id, item),
    findOne: filter => records.get(filter._id),
    deleteOne: filter => records.delete(filter._id),
  }) };
  const env = configured ? { EMAIL_FROM: "sender@example.test", CONTACT_TO: "help@example.test",
    RESEND_API_KEY: "fixture" } : {};
  const app = express();
  app.use(express.json(), routes(db, env, async (url, options) => {
    const data = JSON.parse(options.body);
    sent.push({ url, data });
    return Response.json({ id: "demo" }, { status: data.subject?.includes("Reject") ? 403 : 200 });
  }));
  const server = app.listen(0, "127.0.0.1");
  await require("node:events").once(server, "listening");
  t.after(() => server.close());
  const post = async (path, body) => (await fetch("http://127.0.0.1:" + server.address().port + "/" + path,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).status;
  return { post, sent };
}

test("contact fixes recipient, validates headers, propagates rejection and limits repeats", async t => {
  const { post, sent } = await setup(t);
  assert.equal(await post("contact", { ...contact, subject: "x\nBcc: x" }), 400);
  assert.equal(await post("contact", { ...contact, to: email }), 202);
  assert.deepEqual(sent[0].data.to, ["help@example.test"]);
  assert.equal(sent[0].data.reply_to, email);
  assert.equal(await post("contact", { ...contact, subject: "Reject" }), 502);
  assert.equal(await post("contact", contact), 202);
  assert.equal(await post("contact", contact), 429);
});

test("only confirmed newsletter requests reach Contacts", async t => {
  const { post, sent } = await setup(t);
  assert.equal(await post("subscribe", { email: "bad" }), 400);
  assert.equal(await post("subscribe", { email }), 202);
  assert.equal(sent.length, 1);
  const token = sent[0].data.text.match(/confirm#([a-f0-9]{64})/)[1];
  assert.equal(await post("confirm", { token }), 200);
  assert.equal(await post("confirm", { token }), 410);
  assert.equal(sent[1].url, "https://api.resend.com/contacts");
  assert.deepEqual(sent[1].data, { email });
});

test("missing credentials never return false success", async t => {
  const { post, sent } = await setup(t, false);
  assert.equal(await post("subscribe", { email }), 503);
  assert.equal(await post("contact", contact), 503);
  assert.equal(sent.length, 0);
});
