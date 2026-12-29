const { requireRole } = require("./auth");
const { ObjectId } = require("mongodb");
const step = 1800000, week = 336 * step;
const iso = t => new Date(t).toISOString();
function settings(body) {
  const { enabled, paused, zone, days, capacity, lead, holidays } = body || {};
  const valid = x => Number.isInteger(x) && x >= 0 && x <= 48;
  if (typeof enabled !== "boolean" || typeof paused !== "boolean" ||
      typeof zone !== "string" || zone.length > 80 ||
      !Array.isArray(days) || days.length !== 7 || days.some(d => d !== null &&
        (!Array.isArray(d) || d.length !== 2 || !d.every(valid) || d[0]>=d[1])) ||
      !Number.isInteger(capacity) || capacity < 1 || capacity > 500 ||
      !Number.isInteger(lead) || lead < 30 || lead > 360 ||
      !Array.isArray(holidays) || holidays.length>60 || holidays.some(d =>
        typeof d !== "string" || !/^\d{4}-\d\d-\d\d$/.test(d) || !Number.isFinite(Date.parse(d)) || iso(d).slice(0,10)!==d))
    throw new RangeError("Check your hours, closed dates, lead time and order limit.");
  new Intl.DateTimeFormat("en",{timeZone:zone});
  return { enabled, paused, zone, days, capacity, lead, holidays };
}
function calendar(k) {
  const format = new Intl.DateTimeFormat("sv-SE", { timeZone:k.zone, year:"numeric", month:"2-digit",
    day:"2-digit", hour:"2-digit", minute:"2-digit", hourCycle:"h23" });
  return t => {
    const p = Object.fromEntries(format.formatToParts(t).map(x=>[x.type,x.value]));
    const date = p.year+"-"+p.month+"-"+p.day;
    const hours = k.days[new Date(date).getUTCDay()];
    const half = Number(p.hour)*2 + Number(p.minute)/30;
    return hours && !k.holidays.includes(date) && half>=hours[0] && half<hours[1];
  };
}
function plan(k, counts, now) {
  if (k.paused) return { status:"Paused", slots:[] };
  const open = calendar(k), slots = [];
  let full = false;
  for (let t=Math.ceil((now+k.lead*60000)/step)*step;t<=now+week;t+=step) {
    if (!open(t)) continue;
    const at = iso(t);
    if ((counts.get(at)||0) >= k.capacity) {
      if (!slots.length) full=true;
    } else slots.push(at);
  }
  return { status: !open(now) ? "Closed" : full ? "Busy" : slots.length ? "Open now" : "No slots", slots };
}
async function loads(db, ids, now, session) {
  const rows = await db.orders.aggregate([
    { $match:{ chefUid:{$in:ids}, "delivery.scheduledFor":{$gte:iso(now),$lte:iso(now+week)}, status:{$ne:"cancelled"} } },
    { $group:{ _id:{uid:"$chefUid",at:"$delivery.scheduledFor"}, n:{$sum:1} } }
  ],{session}).toArray();
  const result = new Map(ids.map(id=>[id,new Map()]));
  for (const {_id,n} of rows) result.get(_id.uid).set(_id.at,n);
  return result;
}
async function shared(db, ids, now, session) {
  const kitchens = await db.kitchens.find({_id:{$in:ids},enabled:true},{session}).sort({_id:1}).toArray();
  if (!kitchens.length) return null;
  // Serialize competing reservations and schedule edits. Mongo retries write conflicts.
  if (session) for (const k of kitchens)
    await db.kitchens.updateOne({_id:k._id},{$inc:{revision:1}},{session});
  const counts = await loads(db,kitchens.map(k=>k._id),now,session);
  let common;
  for (const k of kitchens) {
    const {slots}=plan(k,counts.get(k._id),now);
    const available=new Set(slots);
    common=common ? common.filter(t=>available.has(t)) : slots;
  }
  return common;
}
async function reserveSlot(db,ids,destination,session) {
  if (!db.kitchens) return;
  const slots=await shared(db,ids,Date.now(),session);
  if (slots && !slots.includes(destination.delivery?.scheduledFor))
    throw new RangeError("Choose an available delivery slot. Hours or capacity may have changed.");
}
async function unavailable(db) {
  const now=Date.now();
  const kitchens=await db.kitchens.find({enabled:true}).toArray();
  const counts=await loads(db,kitchens.map(k=>k._id),now);
  return kitchens.filter(k=>plan(k,counts.get(k._id),now).status!=="Open now").map(k=>k._id);
}
function routes({getDb,verifyToken}) {
  const router=require("express").Router();
  router.use((req,res,next)=>{res.set("Cache-Control","no-store");next();});
  const chef=[verifyToken,requireRole("chef")];
  router.get("/mine",...chef,async(req,res)=>{
    const db=getDb(), uid=req.user.uid;
    const k=await db.kitchens.findOne({_id:uid});
    const now=Date.now();
    const counts=(await loads(db,[uid],now)).get(uid);
    res.json({schedule:k ? settings(k):null, bookings:[...counts].sort(),status:k?.enabled?plan(k,counts,now).status:"Flexible"});
  });
  router.put("/mine",...chef,async(req,res)=>{
    const schedule=settings(req.body);
    await getDb().kitchens.updateOne({_id:req.user.uid},{$set:schedule},{upsert:true});
    res.json(schedule);
  });
  router.get("/slots",async(req,res)=>{
    const ids=String(req.query.meals||"").split(",");
    if(ids.length>20 || ids.some(id=>!/^[a-f0-9]{24}$/.test(id))) throw new RangeError("Check meal selection.");
    const db=getDb();
    const meals=await db.meals.find({_id:{$in:ids.map(id=>new ObjectId(id))}},{projection:{"chef.uid":1}}).toArray();
    if(meals.length!==ids.length) throw new RangeError("Refresh the cart to check availability.");
    res.json({slots:await shared(db,meals.map(m=>m.chef.uid),Date.now())});
  });
  const report=admin=>async(req,res)=>{
    const db=getDb(), now=Date.now();
    const chefs=await db.users.find({role:"chef",status:"active",uid:{$type:"string"}},{projection:{uid:1,displayName:1}}).toArray();
    const validUntil=await require("./storefronts").credentialDates(db,chefs);
    const keys=chefs.map(c=>c.uid);
    const plans=await db.kitchens.find({_id:{$in:keys},enabled:true}).toArray();
    const byUid=new Map(plans.map(k=>[k._id,k]));
    const counts=await loads(db,admin?keys:[...byUid.keys()],now);
    const late=new Map();
    if(admin) for(const row of await db.orders.aggregate([
      {$match:{chefUid:{$in:keys},"delivery.scheduledFor":{$lt:iso(now)},status:{$in:["pending","accepted","processing","out_for_delivery"]}}},
      {$group:{_id:"$chefUid",n:{$sum:1}}}
    ]).toArray()) late.set(row._id,row.n);
    res.json(chefs.map(c=>{
      const k=byUid.get(c.uid), usage=counts.get(c.uid);
      const p=k?plan(k,usage,now):{status:"Flexible",slots:[]};
      return {id:c._id,verifiedUntil:validUntil(c),status:p.status,next:p.slots[0],...(admin?{name:c.displayName,late:late.get(c.uid)||0,
        booked:[...usage.values()].reduce((a,b)=>a+b,0),capacity:k?.capacity}: {})};
    }));
  };
  router.get("/availability",report(false));
  router.get("/admin",verifyToken,requireRole("admin"),report(true));
  router.use((err,req,res,next)=>err instanceof RangeError ? res.status(400).json({message:err.message}):next(err));
  return router;
}
module.exports={unavailable,routes,settings,plan,reserveSlot,shared};
