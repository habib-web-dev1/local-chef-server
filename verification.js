const express = require("express");
const { randomUUID } = require("node:crypto");
const { requireRole } = require("./auth");
const { admins, notify, send } = require("./notifications");
const day = 86400000;
const types = ["food-safety", "kitchen-permit"];
const conflict = res => res.status(409).json({message:"This application has changed. Refresh before continuing."});

async function normalize(bytes, mime) {
  if (!Buffer.isBuffer(bytes) || !bytes.length) throw new Error("Invalid image");
  const sharp = require("sharp");
  const input = sharp(bytes, {limitInputPixels: 20000000, failOn:"warning"});
  const {format,width,height,pages} = await input.metadata();
  if (!["jpeg","png"].includes(format) || mime !== "image/"+format ||
      pages > 1 || Math.min(width,height)<200) throw new Error("Invalid document");
  return input.rotate().resize({width:2200,height:2200,fit:"inside",withoutEnlargement:true})
    .flatten({background:"white"}).jpeg({quality:88}).toBuffer();
}

function view(row) {
  if (!row) return null;
  const {id,name,type,submittedAt,reviewedAt,note,validUntil,purgeAt} = row;
  const state = validUntil && validUntil<=new Date() && row.state==="approved" ? "expired" : row.state;
  return {id,name,type,submittedAt,reviewedAt,note,validUntil,purgeAt,state};
}

function routes({getDb,verifyToken}) {
  const router=express.Router(),chef=requireRole("chef"),admin=requireRole("admin");
  const records=()=>getDb().verifications;
  router.use(verifyToken);
  router.get("/mine",chef,async(req,res)=>{
    const row=await records().findOne({_id:req.user.uid},{projection:{image:0}});
    const result=view(row);
    if(result?.state==="approved" && result.name!==req.dbUser.displayName)result.state="renamed";
    res.json(row?.purgeAt<=new Date()?null:result);
  });
  router.post("/mine/:type",chef,express.raw({type:["image/jpeg","image/png"],limit:"3mb",inflate:false}),async(req,res)=>{
    if(!types.includes(req.params.type)) return res.sendStatus(400);
    if(await getDb().verificationExpiry===false)return res.status(503).json({message:"Document intake is temporarily unavailable."});
    const uid=req.user.uid, now=new Date(), name=req.dbUser.displayName;
    if(typeof name!=="string" || !name.trim() || name.includes("@") || name.length>120)
      return res.status(400).json({message:"Set a public chef name on your profile first."});
    const eligible={_id:uid,$or:[{state:{$in:["rejected","revoked"]}},{state:"approved",name:{$ne:name}},{validUntil:{$lte:now}},{purgeAt:{$lte:now}}]};
    const existing=await records().findOne({_id:uid},{projection:{id:1}});
    if(existing && !await records().findOne(eligible,{projection:{id:1}}))return conflict(res);
    let image;
    try { image=await normalize(req.body,req.get("content-type")); }
    catch { return res.status(400).json({message:"Use a readable JPEG or PNG, at least 200 pixels per side and up to 20 megapixels."}); }
    const row={_id:uid,id:randomUUID(),name,image,type:req.params.type,state:"pending",submittedAt:now,purgeAt:new Date(+now+30*day)};
    try {
      if(existing){
        const result=await records().replaceOne({...eligible,id:existing.id},row);
        if(!result.modifiedCount)return conflict(res);
      } else await records().insertOne(row);
    } catch(err){if(err.code===11000)return conflict(res);throw err;}
    await notify(getDb(),()=>admins(getDb(),"verification/"+row.id,"account","Chef document submitted",
      "A kitchen credential is ready for review.","verification-review"));
    res.status(201).json(view(row));
  });
  router.delete("/mine/:id",chef,async(req,res)=>{
    const result=await records().deleteOne({_id:req.user.uid,id:req.params.id,state:"pending"});
    if(!result.deletedCount)return conflict(res);
    res.sendStatus(204);
  });
  router.get("/",admin,async(req,res)=>{
    const rows=await records().find({$or:[{purgeAt:null},{purgeAt:{$gt:new Date()}}]},
      {projection:{image:0}}).sort({submittedAt:-1}).toArray();
    res.json(rows.map(view));
  });
  router.get("/:id/document",admin,async(req,res)=>{
    const row=await records().findOneAndUpdate({id:req.params.id,state:"pending",_id:{$ne:req.user.uid},
      purgeAt:{$gt:new Date()}},{$addToSet:{viewers:req.user.uid}});
    if(!row)return res.sendStatus(404);
    res.set({"Content-Type":"image/jpeg","Cache-Control":"private, no-store","Content-Security-Policy":"default-src 'none'; sandbox"});
    res.send(Buffer.from(row.image.buffer));
  });
  router.patch("/:id",admin,async(req,res)=>{
    const {state,note,until}=req.body||{};
    const now=new Date(),revoke=state==="revoked";
    if(!["approved","rejected","revoked"].includes(state) || typeof note!=="string" || note.trim().length<5 || note.length>500)
      return res.status(400).json({message:"Choose a decision and enter a note of 5–500 characters."});
    const filter={id:req.params.id,_id:{$ne:req.user.uid},state:revoke?"approved":"pending"};
    if(!revoke)Object.assign(filter,{purgeAt:{$gt:now},viewers:req.user.uid});
    const fields={state,note:note.trim(),reviewedAt:now,reviewer:req.user.uid};
    if(state==="approved"){
      const end=new Date(String(until)+"T23:59:59.999Z");
      if(typeof until!=="string" || !Number.isFinite(+end) || end.toISOString().slice(0,10)!==until ||
        end<=now || end>+now+366*day)return res.status(400).json({message:"Choose a valid expiry within one year."});
      const row=await records().findOne(filter,{projection:{name:1}});
      if(!row || !await getDb().users.findOne({uid:row._id,status:"active",role:"chef",displayName:row.name}))
        return conflict(res);
      fields.validUntil=end;
    }
    const row=await records().findOneAndUpdate(filter,{$set:fields,$unset:{image:"",purgeAt:"",viewers:"",...(revoke?{validUntil:""}:{})}},
      {returnDocument:"after",projection:{image:0}});
    if(!row)return conflict(res);
    await notify(getDb(),()=>send(getDb(),row._id,"verification/"+row.id+"/"+state,"account",
      "Chef verification "+state,"View the decision in your dashboard.","verification","chef"));
    res.json(view(row));
  });
  router.use((err,req,res,next)=>err.type==="entity.too.large"?res.status(413).json({message:"Choose an image up to 3 MB."}):next(err));
  return router;
}
module.exports={routes,normalize,view};
