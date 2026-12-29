import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createHash} from "node:crypto";
import {initQueue,enqueue,jobs,lockedDrafts,Queue,hash} from "../server/publication.ts";
import {GitHub} from "../server/releaseRemote.ts";
import {repository} from "../src/publication.ts";
import {recover} from "../server/recoverPublished.ts";

const proofSha="1".repeat(40), head="2".repeat(40), merge="3".repeat(40), main="4".repeat(40);
const routes=["#/collections/test","#/wallpapers?art=art"];
const assets=["thumb","preview","download"].map(k=>({url:"./releases/test/"+k+".webp",bytes:3,sha256:hash("abc")}));
const entry={release:{id:"test",cover:1,members:[1],title:"Test"},works:[{id:1,slug:"art",
  variants:Object.fromEntries(["thumb","preview","download"].map((k,i)=>[k,assets[i]]))}]};
const proof={sha:proofSha,entry,assets,routes,files:["app/src/content/published.json",...assets.map(a=>"app/public/"+a.url.slice(2))]};
function setup(t:TestContext,count=2) {
  const root=mkdtempSync(join(tmpdir(),"ns066-")),file=join(root,"drafts.sqlite");
  let db=new DatabaseSync(file);
  initQueue(db);
  const ids=Array.from({length:count},(_,i)=>enqueue(db,{draftId:"d"+i,approval:{
    mode:"manual",repository,revision:1,assignmentHash:hash("a")}} as any,"a","Test "+i));
  const patch=(i:number,values:object)=>{
    const body=JSON.stringify({...jobs(db)[i],...values});
    db.prepare("UPDATE publications SET body=?,checksum=? WHERE id=?").run(body,hash(body),ids[i]);
  };
  patch(0,{stage:"reconciling",proof,pr:62,exposed:true,divergence:{head,merge},
    recovery:{operation:"branch",paused:true,cancelling:true,attempts:4,absent:0}});
  const writes:string[]=[];
  const api=new class extends GitHub {
    pr=62;
    detail={number:62,repo:repository,target:repository,branch:"release/"+ids[0],base:"main",head,
      state:"closed",merged:true,merged_at:"2026-01-01T00:00:00Z",merge_commit_sha:merge};
    bad="";
    deployed=main;
    override snapshot=async (_s:AbortSignal,rev:string,index:string,paths:string[])=>{
      assert.equal(index,proof.files[0]);
      assert.deepEqual(paths,["app/public/releases/test/"]);
      const catalog=this.bad===rev?[{...entry,release:{...entry.release,cover:9}}]:[entry];
      if(this.bad==="large") for(let i=0;i<3500;i++)catalog.push({...entry,release:{...entry.release,id:"r"+i}});
      const text=JSON.stringify(catalog);
      if(this.bad==="large")assert(text.length>1024*1024);
      const blobs=new Map(proof.files.slice(1).map(path=>[path,
        this.bad==="blob"?main:createHash("sha1").update("blob 3\0abc").digest("hex")]));
      if(this.bad==="extra")blobs.set("app/public/releases/test/extra.webp",main);
      return {text,blobs};
    };
    override async api(_:AbortSignal,path:string,filter?:string,body?:object):Promise<any>{
      if(body)writes.push(path);
      if(this.bad==="offline")throw Error();
      if(path.startsWith("/pulls?"))return [this.pr];
      if(path==="/pulls/"+this.pr)return this.detail;
      if(path.startsWith("/compare/"))return this.bad==="ancestry"?"diverged":"ahead";
      if(path==="/branches/main")return main;
      if(path.startsWith("/actions/workflows/"))return [{id:8,status:"completed",conclusion:"success",head_sha:this.deployed}];
      if(path.startsWith("/actions/runs/"))return (this.bad==="pages"?["verify"]:["verify","deploy","readback"])
        .map(name=>({name,conclusion:"success",head_sha:this.deployed}));
      throw Error(path);
    }
    override async get(path:string){
      if(path.startsWith("revision"))return Response.json({revision:this.bad==="old"?merge:this.deployed,
        releases:[{release:"test",assets,links:routes}]});
      if(path.startsWith("#"))return new Response('id="app" content="'+this.deployed+'"');
      return new Response(this.bad==="webp"?"xyz":"abc");
    }
    override async push(){writes.push("push")}
    override async create(){writes.push("create");return 99}
    override async merge(){writes.push("merge");return undefined}
  }();
  t.after(()=>{db.close();rmSync(root,{recursive:true,force:true});assert.deepEqual(writes,[])});
  return {api,patch,ids,run:(i=0,action="preview",token="")=>recover(db,api,ids[i],action,token),
    restart(){db.close();db=new DatabaseSync(file)},get db(){return db},
    queue:()=>new Queue(db,()=>{writes.push("import");throw Error()},"","",undefined,api)};
}
for(const count of [2,10])test("NS-066 changed PR HEAD, later deployment and durable pause "+count,async t=>{
  const f=setup(t,count);
  const preview=await f.run();
  assert.equal(preview.live,true);
  assert.equal(jobs(f.db)[0].stage,"reconciling");
  await f.run(0,"apply",preview.token);
  f.restart();
  const q=f.queue();
  await q.tick(Infinity);
  assert.equal(q.list()[0].id,f.ids[1]);
  assert.equal(jobs(f.db)[0].stage,"live");
  assert.deepEqual(jobs(f.db)[0].proof,proof);
  assert.equal(jobs(f.db)[0].links?.length,2);
  assert.equal(jobs(f.db)[1].stage,"preparing");
  assert.ok(lockedDrafts(f.db).has("d0"));
  await q.close();
});
test("NS-071 R2 manual Mobile audit covers large catalogs and rejects extra files",async t=>{
  const f=setup(t); f.api.bad="large";assert((await f.run()).live);
  f.api.bad="extra";assert(!(await f.run()).live);
});
for(const bad of [merge,main,"blob","pages","old","webp","ancestry"])test("NS-066 refuse Live on "+bad,async t=>{
  const f=setup(t);
  f.api.bad=bad;
  if(bad==="ancestry")await assert.rejects(f.run());
  else {
    const p=await f.run();
    assert.equal(p.live,false);
    await assert.rejects(f.run(0,"apply",p.token));
  }
  assert.equal(jobs(f.db)[0].stage,"reconciling");
});
for(const what of ["number","branch","repo","base","open","offline"])test("NS-066 reject ambiguous "+what,async t=>{
  const f=setup(t);
  if(what==="offline")f.api.bad=what;
  else if(what==="open")Object.assign(f.api.detail,{state:"open",merged:false,merged_at:null});
  else Object.assign(f.api.detail,{[what]:"other"});
  await assert.rejects(f.run());
  await assert.rejects(f.run(0,"archive"));
  assert.equal(jobs(f.db)[0].stage,"reconciling");
});
test("NS-066 missing proof requires explicit different decision and never unlocks",async t=>{
  const f=setup(t);
  f.patch(0,{proof:undefined});
  const p=await f.run();
  assert.equal(p.live,false);
  await assert.rejects(f.run(0,"archive",""));
  await f.run(0,"archive",p.token);
  f.restart();
  assert.equal(jobs(f.db)[0].stage,"archived");
  assert.ok(lockedDrafts(f.db).has("d0"));
  assert.equal(jobs(f.db)[0].links,undefined);
  await assert.rejects(f.run(0,"apply",p.token));
});
test("NS-066 recover behind blocker once, preserve cancellation and proof",async t=>{
  const f=setup(t,4);
  f.patch(1,{stage:"failed",resume:"deploying",merged:merge,pr:87,exposed:true,proof});
  f.patch(2,{stage:"cancelled"});
  f.api.pr=87;
  Object.assign(f.api.detail,{number:87,branch:"release/"+f.ids[1],head:proofSha});
  const p=await f.run(1);
  const runs=await Promise.allSettled([f.run(1,"apply",p.token),f.run(1,"apply",p.token)]);
  assert.equal(runs.filter(r=>r.status==="fulfilled").length,1);
  f.restart();
  assert.deepEqual(jobs(f.db).map(j=>j.stage),["reconciling","live","cancelled","preparing"]);
  assert.deepEqual(f.queue().list().filter(j=>j.position).map(j=>j.id),[f.ids[0],f.ids[3]]);
});
test("NS-066 stale preview or changing evidence cannot release a row",async t=>{
  const f=setup(t);
  const p=await f.run();
  f.api.bad="old";
  await assert.rejects(f.run(0,"apply",p.token));
  f.api.bad="";
  const saving=f.run(0,"apply",p.token);
  f.patch(0,{message:"updated"});
  await assert.rejects(saving);
  assert.equal(jobs(f.db)[0].message,"updated");
});
test("NS-066 latest successful Pages between merge and main must match both catalogs",async t=>{
  const f=setup(t);
  f.api.deployed="5".repeat(40);
  const p=await f.run();
  assert.equal(p.live,true);
  assert.equal(p.revision,f.api.deployed);
  f.api.bad=f.api.deployed;
  assert.equal((await f.run()).live,false);
  await assert.rejects(f.run(0,"apply",p.token));
});
test("NS-066 audit excludes concurrent commands and pause needs explicit resume",async t=>{
  const f=setup(t);
  const q=f.queue();
  const reading=q.auditPublication(f.ids[0],"preview");
  await assert.rejects(q.auditPublication(f.ids[0],"preview"));
  assert.throws(()=>q.command(f.ids[0],"cancel"));
  const p=await reading;
  await q.auditPublication(f.ids[0],"apply",p.token);
  assert.ok(q.paused());
  assert.throws(()=>q.command(f.ids[0],"resumeQueue"));
  q.command(f.ids[1],"resumeQueue");
  assert.equal(q.paused(),false);
  await q.close();
});
test("NS-066 preview of a later PR cannot wake an idle worker",async t=>{
  const f=setup(t);
  f.patch(0,{stage:"preparing",recovery:undefined,pr:undefined,proof:undefined,exposed:false});
  f.patch(1,{stage:"failed",resume:"deploying",merged:merge,pr:62,exposed:true,proof});
  f.api.detail.branch="release/"+f.ids[1];
  const q=f.queue();
  let starts=0;
  q.start=()=>{starts++};
  await q.auditPublication(f.ids[1],"preview");
  assert.equal(starts,0);
  assert.equal(jobs(f.db)[0].stage,"preparing");
  await q.close();
});
