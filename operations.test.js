const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { operations, protect, handleError } = require("./operations");
const { upload } = require("./upload");

async function fixture(t) {
  const app = express();
  app.disable("x-powered-by");
  app.use(protect, express.json());
  const counts = [];
  const deps = {
    verifyToken(req,res,next) {
      if (!req.headers.role) return res.sendStatus(401);
      req.user = req.dbUser = { uid:"test", role:req.headers.role, status:"active" };
      next();
    },
    getDb: () => ({
      uploadUsage: { findOneAndUpdate: async () => ({ count:1 }) },
      errorCounts: {
        updateOne: async (filter,update) => counts.push({filter,update}),
        find: () => ({ sort: () => ({ toArray: async () => counts }) }),
      },
    }),
  };
  operations(app, deps);
  app.get("/orders/:id", () => { throw Error("private-test-data"); });
  app.post("/uploads/photo", ...upload(deps, async (url, options) => {
    assert.equal(url,"https://api.imgbb.com/1/upload");
    assert.equal(options.body.get("key"), "test-only");
    return Response.json({ success:true, data:{ display_url:"https://i.ibb.co/test.jpg", delete_url:"private" } });
  }));
  app.use(handleError);
  const server = app.listen(0, "127.0.0.1");
  await require("events").once(server,"listening");
  t.after(() => server.close());
  return { counts, call: (path, options) => fetch("http://127.0.0.1:"+server.address().port+path, options) };
}

test("monitoring records coarse counters only and requires active admins for reports", async t => {
  const { counts, call } = await fixture(t);
  const event = area => call("/monitor/events", {method:"POST",headers:{"content-type":"application/json"},
    body: JSON.stringify({ area, type:"render", message:"private-test-data" })});
  assert.equal((await event("dashboard")).status,204);
  assert.equal((await event("private-test-data")).status,400);
  const result = await call("/orders/private-test-data?code=private-test-data");
  assert.equal(result.status,500);
  assert.equal(result.headers.get("cache-control"), "private, no-store");
  assert.equal(result.headers.get("x-content-type-options"),"nosniff");
  assert.ok(!(await result.text()).includes("private-test-data"));
  assert.equal(counts.length,2);
  assert.ok(!JSON.stringify(counts).includes("private-test-data"));
  assert.equal((await call("/monitor/summary")).status,401);
  assert.equal((await call("/monitor/summary",{headers:{role:"chef"}})).status,403);
  const report = await call("/monitor/summary",{headers:{role:"admin"}});
  assert.equal((await report.json()).rows.length,2);
});

test("upload route authenticates, validates image headers and returns only the photo URL",async t=>{
  process.env.IMAGE_HOSTING_KEY = "test-only";
  const { call } = await fixture(t);
  const send = (role,body) => call("/uploads/photo",{method:"POST",headers:{role,"content-type":"image/png"},body});
  const image = Buffer.from("89504e470d0a1a0a0000000d49484452","hex");
  assert.equal((await send("",image)).status,401);
  assert.equal((await send("user", Buffer.alloc(32))).status,400);
  assert.equal((await send("user", Buffer.alloc(3145729))).status,413);
  assert.deepEqual(await (await send("chef",image)).json(),{url:"https://i.ibb.co/test.jpg"});
});

test("ordinary catalog queries limit rows before loading ratings and exclude chef contact details",async()=>{
  let pipeline;
  const api = require("./controllers/meals.controller")(()=>({meals:{aggregate(p){
    pipeline=p;
    return { toArray: async()=>[{meals:[],totals:[]}] };
  }}}));
  await api.getAllMeals({query:{}},{send(){}});
  const stages=pipeline.at(-1).$facet.meals;
  assert.ok(stages.findIndex(s=>s.$limit)<stages.findIndex(s=>s.$lookup));
  assert.equal(stages.at(-1).$project["chef.email"],undefined);
  assert.equal(stages.at(-1).$project["chef.uid"],1);
});
