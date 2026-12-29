const test=require("node:test");
const assert=require("node:assert/strict");
const {MongoClient,ObjectId}=require("mongodb");
const express=require("express");
const routes=require("./disputes");
const {recordRefund}=require("./fulfillment");
const {entry}=require("./routes/finance.route");

test("cash refunds expose previously settled fees for reconciliation",()=>{
  const r=entry({status:"delivered",payment:{status:"refunded"},commissionSettlement:{cents:125}});
  assert.equal(r.credit,125);
  assert.equal(r.net,0);
});

test("case permissions, concurrent decisions, webhook reconciliation and cash returns",{skip:!process.env.TEST_DISPUTES_DB},async t=>{
  require("dotenv").config({quiet:true});
  const client=new MongoClient(process.env.DATABASE_URI);
  const db=client.db("qa_cases_"+new ObjectId());
  const orders=db.collection("orders");
  const deps={orders,ObjectId};
  let count=0,refund;
  const app=express();
  app.use(express.json());
  app.use(routes({getDb:()=>deps,verifyToken:(req,res,next)=>{
    const uid=req.headers.actor;
    req.user={uid};req.dbUser={role:uid,status:"active"};next();
  }},{refunds:{create:async(data,opts)=>{
    count++;
    assert.equal(opts.idempotencyKey,"cancel-"+data.metadata.orderId);
    return refund={...data,id:"re_test",currency:"usd",status:"pending"};
  }}}));
  const server=app.listen(0,"127.0.0.1");
  t.after(async()=>{server.close();try{await db.dropDatabase()}finally{await client.close()}});
  await require("node:events").once(server,"listening");
  const call=async(actor,path,data)=>fetch("http://127.0.0.1:"+server.address().port+"/"+path,{
    headers:{actor,"Content-Type":"application/json"},method:data?"POST":"GET",body:JSON.stringify(data)
  }).then(r=>r.status);
  const file={reason:"Delivery issue",details:"Box arrived damaged",request:"refund"};
  const decision={action:"approved",amount:10,note:"Full refund approved"};
  assert.equal(await call("buyer",""),403);
  for(const method of ["cod","stripe","declined","resolved"]){
    const _id=new ObjectId(),id=String(_id);
    await orders.insertOne({_id,userUid:"buyer",chefUid:"chef",totalPrice:10,status:"pending",
      payment:{status:"paid",method:method==="stripe"?"stripe":"cod",intent:method==="stripe"?"pi_test":null}});
    assert.equal(await call("buyer",id,file),409);
    await orders.updateOne({_id},{$set:{status:"delivered"}});
    assert.equal(await call("other",id,file),409);
    assert.equal(await call("buyer",id,{...file,details:""}),400);
    assert.equal(await call("buyer",id,file),201);
    assert.equal(await call("buyer",id,file),409);
    assert.equal(await call("admin",""),200);
    assert.equal(await call("buyer",id+"/reply",decision),403);
    assert.equal(await call("chef",id+"/reply",decision),200);
    const resolve=(data,actor="admin")=>call(actor,id+"/resolve",data);
    assert.equal(await resolve(decision,"chef"),403);
    assert.equal(await resolve(decision),409);
    const replyAt=(await orders.findOne({_id})).dispute.reply.at;
    const vote={...decision,replyAt};
    if(["declined","resolved"].includes(method)){
      assert.equal(await resolve({...vote,action:method}),200);
      assert.equal((await orders.findOne({_id})).payment.status,"paid");
      continue;
    }
    assert.equal(await resolve({...vote,amount:9}),409);
    assert.deepEqual((await Promise.all([resolve(vote),resolve(vote)])).sort(),[200,409]);
    assert.equal((await orders.findOne({_id})).payment.status,"refund_pending");
    if(method==="cod"){
      assert.equal(await resolve({action:"sync"}),409);
      const returned={...vote,action:"cashReturned"};
      assert.equal(await resolve(returned),200);
      assert.equal(await resolve(returned),409);
    }else{
      assert.equal(await resolve({...vote,action:"cashReturned"}),409);
      await recordRefund(deps,{...refund,status:"succeeded",amount:1});
      assert.equal((await orders.findOne({_id})).payment.status,"refund_pending");
      await recordRefund(deps,{...refund,status:"succeeded"});
      await recordRefund(deps,refund);
    }
    const final=await orders.findOne({_id});
    assert.equal(final.status,"delivered");
    assert.equal(final.payment.status,"refunded");
  }
  assert.equal(count,1);
});
