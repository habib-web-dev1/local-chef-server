const {Router}=require("express");
const {requireRole}=require("./auth");
const {notify,admins,send,orderEvent}=require("./notifications");
const {refundOrder,change}=require("./fulfillment");

const reasons=["Missing items","Incorrect meal","Quality issue","Delivery issue","Billing issue","Other"];
const valid=text=>typeof text==="string" && text.trim().length>=5 && text.length<=1200;
const conflict=res=>res.status(409).json({message:"This order or case has changed. Refresh and check its status."});
const invalid=res=>res.status(400).json({message:"Choose an action and enter 5–1200 characters."});

async function announce(db,o,stage) {
  await notify(db,async()=>{
    const id=String(o._id),key="case/"+id+"/"+stage;
    const message="Order #"+id.slice(-8)+" · "+stage;
    const args=[key,"support","Order dispute",message];
    await Promise.all([
      send(db,o.userUid,...args,"my-orders?focus="+id),
      send(db,o.chefUid,...args,"order-requests?focus="+id,"chef"),
      admins(db,...args,"disputes"),
    ]);
  });
}

module.exports=({getDb,verifyToken},stripe=require("stripe")(process.env.STRIPE_SECRET_KEY))=>{
  const r=Router(),admin=requireRole("admin");
  r.use(verifyToken,(req,res,next)=>{res.set("Cache-Control","private, no-store");next();});
  r.param("id",(req,res,next,id)=>{
    if(!/^[a-f0-9]{24}$/.test(id)) return res.sendStatus(400);
    req.orderId=new (getDb().ObjectId)(id);
    next();
  });
  r.get("/",admin,async(req,res)=>{
    const rows=await getDb().orders.find({"dispute.state":{$exists:true}},{projection:{
      mealName:1,chefName:1,userName:1,totalPrice:1,createdAt:1,dispute:1,
      "payment.method":1,"payment.status":1,"payment.intent":1,"commissionSettlement.cents":1
    }}).sort({"dispute.createdAt":-1}).toArray();
    res.json(rows.map(({payment,...row})=>({...row,payment:{method:payment.method,status:payment.status,
      refundable:payment.method==="cod" || !!payment.intent}})));
  });
  r.post("/:id",async(req,res)=>{
    const {reason,details,request}=req.body||{};
    if(!reasons.includes(reason)||!valid(details)||!["refund","review"].includes(request))return invalid(res);
    const db=getDb();
    const order=await db.orders.findOneAndUpdate({_id:req.orderId,userUid:req.user.uid,
      status:"delivered","payment.status":"paid",dispute:null},
      {$set:{dispute:{state:"open",reason,details:details.trim(),request,createdAt:new Date()}}});
    if(!order)return conflict(res);
    await announce(db,order,request==="refund"?"Refund requested":"Review requested");
    res.sendStatus(201);
  });
  r.post("/:id/reply",requireRole("chef"),async(req,res)=>{
    const note=req.body?.note;
    if(!valid(note))return invalid(res);
    const db=getDb();
    const order=await db.orders.findOneAndUpdate({_id:req.orderId,chefUid:req.user.uid,
      "dispute.state":"open","dispute.reply":null},{$set:{"dispute.reply":{note:note.trim(),at:new Date()}}});
    if(!order)return conflict(res);
    await announce(db,order,"Chef replied");
    res.sendStatus(200);
  });
  r.post("/:id/resolve",admin,async(req,res)=>{
    const {action,note,amount}=req.body||{};
    if(!["declined","resolved","approved","cashReturned","sync"].includes(action)||
        (action!=="sync"&&!valid(note)))return invalid(res);
    const db=getDb();
    const o=await db.orders.findOne({_id:req.orderId,status:"delivered","dispute.state":{$exists:true}});
    if(!o || [o.userUid,o.chefUid].includes(req.user.uid))return conflict(res);
    const cash=o.payment.method==="cod";
    const sync=async()=>{
      try { await refundOrder(db,stripe,o); res.sendStatus(200); }
      catch { res.status(503).json({message:"Approval recorded. Check Stripe status before retrying."}); }
    };
    if(action==="sync"){
      if(cash||o.dispute.state!=="approved"||o.payment.status!=="refund_pending")return conflict(res);
      return sync();
    }
    const returned=action==="cashReturned",approve=action==="approved";
    if((approve||returned) && (amount!==o.totalPrice || !(amount>0) || (!cash && (returned || !o.payment.intent))))return conflict(res);
    if(!returned && (req.body.replyAt??null)!==(o.dispute.reply?.at?.toISOString()??null))return conflict(res);
    const at=new Date(),decision={note:note.trim(),at};
    const fields=returned ? {"dispute.cashReturned":decision,"cashRefundRecordedBy":req.user.uid,"payment.status":"refunded"} :
      {"dispute.state":action,"dispute.decision":decision,disputeResolvedBy:req.user.uid};
    if(approve)fields["payment.status"]="refund_pending";
    const filter={_id:o._id,"dispute.state":returned?"approved":"open",
      "payment.status":returned?"refund_pending":"paid",status:"delivered",totalPrice:o.totalPrice,
      "dispute.reply":o.dispute.reply??null};
    const result=await db.orders.updateOne(filter,approve||returned ? change(fields["payment.status"],fields):{$set:fields});
    if(!result.modifiedCount)return conflict(res);
    await announce(db,o,returned?"Cash return recorded":"Case "+action);
    if(returned)await notify(db,()=>orderEvent(db,o,"refunded"));
    if(approve&&!cash)return sync();
    res.sendStatus(200);
  });
  return r;
};
