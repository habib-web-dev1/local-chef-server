const test=require("node:test"), assert=require("node:assert/strict");
const {settings,plan,shared,reserveSlot}=require("./kitchens");
const {MongoClient,ObjectId}=require("mongodb");
const base={enabled:true,paused:false,zone:"Asia/Dhaka",days:Array(7).fill([18,22]),capacity:1,lead:30,holidays:[]};
const now=Date.parse("2026-01-04T03:00:00Z");
test("local hours, lead, closure, capacity and blackout dates",()=>{
  const p=plan(settings(base),new Map(),now);
  assert.equal(p.status,"Open now");
  assert.equal(p.slots[0],"2026-01-04T03:30:00.000Z");
  assert.equal(plan(base,new Map([[p.slots[0],1]]),now).status,"Busy");
  assert.equal(plan({...base,holidays:["2026-01-04"]},new Map(),now).status,"Closed");
  assert.equal(plan({...base,paused:true},new Map(),now).slots.length,0);
  assert.throws(()=>settings({...base,capacity:0}));
  assert.throws(()=>settings({...base,zone:"missing"}));
  assert.throws(()=>settings({...base,days:Array(7).fill([18,18])}));
});
test("DST skips missing local delivery hours",()=>{
  const p=plan({...base,zone:"America/New_York",days:Array(7).fill([4,6])},new Map(),Date.parse("2026-03-08T05:00Z"));
  assert.equal(p.slots[0],"2026-03-09T06:00:00.000Z");
});
test("checkout contention, mixed kitchens and cancellation",{skip:!process.env.TEST_KITCHEN_DB},async t=>{
  require("dotenv").config({quiet:true});
  const client=new MongoClient(process.env.DATABASE_URI);
  const tmp=client.db("qa_slots_"+new ObjectId());
  t.after(async()=>{try{await tmp.dropDatabase()}finally{await client.close()}});
  const db={orders:tmp.collection("orders"),kitchens:tmp.collection("kitchens")};
  await db.orders.createIndex({chefUid:1});
  assert.equal(await shared(db,["legacy"],Date.now()),null);
  await db.kitchens.insertMany([{...base,_id:"a",days:Array(7).fill([0,48])},{...base,_id:"b",paused:true}]);
  assert.deepEqual(await shared(db,["a","b"],Date.now()),[]);
  const delivery={scheduledFor:(await shared(db,["a","legacy"],Date.now()))[1]};
  const book=()=>client.withSession(session=>session.withTransaction(async()=>{
    await reserveSlot(db,["a"],{delivery},session);
    await db.orders.insertOne({chefUid:"a",delivery,status:"pending"},{session});
  }));
  const results=await Promise.allSettled([book(),book()]);
  assert.equal(results.filter(r=>r.status==="fulfilled").length,1);
  assert.match(results.find(r=>r.status==="rejected").reason.message,/available delivery slot/);
  await db.orders.updateOne({chefUid:"a"},{$set:{status:"cancelled"}});
  await book();
  assert.equal(await db.orders.countDocuments({status:"pending"}),1);
});
