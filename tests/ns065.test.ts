import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Queue, initQueue, enqueue, jobs, hash, type Job } from "../server/publication.ts";
import { GitHub } from "../server/releaseRemote.ts";
import { repository } from "../server/publishing.ts";
import { fingerprint } from "../server/releaseReview.ts";
import type { ReleaseDraft } from "../src/releaseDraft.ts";
import type { Review } from "../src/releaseReview.ts";

const base = "1".repeat(40), next = "2".repeat(40);
function setup(count: number, path = ":memory:") {
  const db = new DatabaseSync(path);
  initQueue(db);
  db.exec("CREATE TABLE drafts(id TEXT,body TEXT,revision INTEGER,checksum TEXT)");
  const drafts = new Map<string,ReleaseDraft>();
  function submit(d: ReleaseDraft, sha: string, number: number) {
    const assignment = JSON.stringify({key:d.draftId,number,slug:d.draftId,items:[{id:10000+number}]});
    d.approval = {mode:"manual", repository, base:sha, revision:d.revision++, content:fingerprint(d),
      at:"now", rights:true, publicOnly:true, reviewId:hash(assignment+sha), assignmentHash:hash(assignment)};
    db.prepare("INSERT OR REPLACE INTO identities VALUES(?,?)").run(d.draftId,assignment);
    return enqueue(db,d,assignment,d.draftId);
  }
  for(let n=1;n<=count;n++){
    const draftId="edition-"+n;
    const d={draftId,revision:1,picks:[]} as unknown as ReleaseDraft;
    drafts.set(draftId,d);
    submit(d,base,1);
  }
  const read=(id:string)=>drafts.get(id)!;
  return {db,read,submit};
}
test("NS-065 disk restart retains renewed FIFO slot and cancellation releases exactly one blocker", async t => {
  const root = mkdtempSync(join(tmpdir(), "ns065-fifo-"));
  const path = join(root, "queue.sqlite");
  const { db, read, submit } = setup(10, path);
  let connection = db;
  t.after(() => {
    connection.close();
    rmSync(root, { recursive: true, force: true });
  });
  const remote = new class extends GitHub {
    override async inspect() { return {}; }
    override async api(_: AbortSignal, path: string) { return path ? {sha: next} : true; }
  }();
  const original = new Queue(db, read, "", "", undefined, remote);
  const ids = original.list().map(j => j.id);
  await original.tick(Infinity);
  assert.equal(original.list()[0].needsConsent, true);
  const renewed = submit(read("edition-1"), next, 2);
  await original.close();
  db.close();
  connection = new DatabaseSync(path);
  initQueue(connection);
  const restored = new Queue(connection, read, "", "", undefined, remote);
  assert.deepEqual(restored.list().map(j => j.id), [renewed, ...ids.slice(1)]);
  assert.throws(() => restored.command(ids[0], "cancel"));
  await restored.command(renewed, "cancel");
  const line = restored.list().filter(j => j.position);
  assert.deepEqual(line.map(j => j.id), ids.slice(1));
  assert.equal(line[0].position, 1);
  assert.ok(line.slice(1).every(j => j.blocker?.id === ids[1]));
  await restored.close();
});
test("NS-065 Pages blocks second release and main invalidates its provisional assignment",async t=>{
  const {db,read}=setup(2);
  t.after(()=>db.close());
  const first=jobs(db)[0];
  const body=JSON.stringify({...first,stage:"deploying",merged:next,pr:85,exposed:true});
  db.prepare("UPDATE publications SET body=?,checksum=? WHERE id=?").run(body,hash(body),first.id);
  let live=false;
  const remote=new class extends GitHub {
    override async live(){return live?{message:"Live",links:["url"]}:{message:"Pages"}}
    override async inspect(){return {}}
    override async api(_:AbortSignal,path:string){return path?{sha:next}:true}
  }();
  const q=new Queue(db,read,"","",undefined,remote);
  await q.tick(Infinity);
  const second=q.list().find(j=>j.draftId==="edition-2")!;
  live=true;
  await q.tick(Infinity);
  await q.tick(Infinity);
  const identity=db.prepare("SELECT body FROM identities WHERE id='edition-2'").get();
  console.log("Pages",second.stage,"after merge",jobs(db)[1].stage,"old assignment",!!identity);
  assert.equal(jobs(db)[1].stage,"review");
  assert.equal(read("edition-2").approval,null);
  assert.equal(identity,undefined);
  assert.equal(second.position,2);
  assert.equal(second.blocker?.pr,85);
  await q.close();
});

import { differences, snapshot } from "../server/publicationReview.ts";
import { Closed, Stop } from "../server/publicationGuard.ts";
import { lockedDrafts } from "../server/publication.ts";

function report(sha:string, id:number) {
  return {
    entry:{release:{title:"Ink",slug:"ink",number:id,cover:id},works:[{id,slug:"blue",variants:{}}]},
    frames:[{id,crops:[{ratio:"9:16",x:2}]}],assets:[{url:"./blue.webp",bytes:1,sha256:hash("1")}],
    bytes:1,base:sha,reviewId:hash(sha),preview:{url:"secret"}
  } as unknown as Review;
}
test("NS-065 changes include catalog, order, cover, metadata, framing and WebP even on a code-only SHA",()=>{
  const j={approval:{base},snapshot:snapshot(report(base,1))} as Job;
  assert.ok(!JSON.stringify(j.snapshot).includes("secret"));
  assert.match(differences(j,report(next,1)).join(" "),/требуется согласие/);
  const updated=report(next,2);
  updated.entry.release.description="Revised";
  updated.frames[0].crops[0].x++;
  updated.assets[0].sha256=hash("2");
  const diff=differences(j,updated).join(" ");
  for(const name of ["номер выпуска","обложки","Порядок","описание","кадрирование","WebP"])
    assert.ok(diff.includes(name),name);
  delete j.snapshot;
  assert.match(differences(j,updated).join(" "),/не сохранён/);
});

for (const count of [2,10]) test("NS-065 FIFO, restart every step, shared provisional numbers x"+count, async t=>{
  const {db,read,submit}=setup(count);
  t.after(()=>db.close());
  let main=base, clock=0, lastLive=0;
  const branches=new Set<string>(), pulls=new Map<string,number>(), merges=new Map<string,string>();
  const live:string[]=[], gaps:number[]=[];
  const remote=new class extends GitHub {
    override async inspect(j:Job){
      return {head:branches.has(j.branch)?j.proof!.sha:undefined,pr:pulls.get(j.branch),merged:merges.get(j.branch)};
    }
    override async api(_:AbortSignal,path:string){return path?{sha:main}:true}
    override async create(j:Job){
      assert.equal(j.approval.base,main);
      assert.ok(!pulls.has(j.branch));
      pulls.set(j.branch,pulls.size+1);
      if(pulls.size===1)throw Error("lost create response");
      return pulls.size;
    }
    override async ci(){return "Проверки пройдены"}
    override async live(j:Job){
      if(!j.polls)return {message:"Pages"};
      live.push(j.draftId);
      lastLive=clock;
      return {message:"Live",links:["url"]};
    }
  }();
  class Trial extends Queue {
    override async check():ReturnType<Queue["check"]>{return {} as Awaited<ReturnType<Trial["check"]>>}
    override async prepare(j:Job){
      assert.equal(JSON.parse(j.assignment).number,live.length+1);
      assert.equal(j.approval.base,main);
      assert.ok(!branches.has(j.branch));
      branches.add(j.branch);
      j.proof={sha:hash(j.id).slice(0,40)} as Job["proof"];
      j.exposed=true;
      j.stage="creating";
      if(branches.size===1)throw Error("lost push response");
      j.pushed=true;
    }
  }
  for(let n=0;n<150 && live.length<count;n++){
    const q=new Trial(db,read,"","",undefined,remote);
    const line=q.list().filter(x=>x.position);
    assert.deepEqual(line.map(x=>x.position),Array.from({length:count-live.length},(_,i)=>i+1));
    const first=line[0];
    assert.equal(first.draftId,"edition-"+(live.length+1));
    assert.ok(line.slice(1).every(j=>j.stage==="queued" && j.blocker?.id===first.id));
    if(first.needsConsent){
      const d=read(first.draftId);
      assert.equal(d.approval,null);
      gaps.push(clock-lastLive);
      // Simulated owner explicitly accepts a new preview against current main.
      submit(d,main,live.length+1);
    }else{
      const j=jobs(db).find(x=>x.id===first.id)!;
      if(j.stage==="waiting"){
        main=hash(j.id+"merge").slice(0,40);
        merges.set(j.branch,main);
      }
      clock=Math.max(clock+500,j.due);
      await q.tick(clock);
    }
    await q.close();
  }
  assert.equal(live.length,count);
  assert.equal(pulls.size,count);
  assert.equal(branches.size,count);
  assert.deepEqual(gaps,Array(count-1).fill(500));
  console.log("virtual Live to reapproval request (ms)",gaps);
});

function setJob(db:DatabaseSync, patch:Partial<Job>){
  const first=jobs(db)[0],body=JSON.stringify({...first,...patch});
  db.prepare("UPDATE publications SET body=?,checksum=? WHERE id=?").run(body,hash(body),first.id);
  return first.id;
}
for(const stage of ["checking","deploying"] as const)
test("NS-065 "+stage+" failure blocks followers until same operation retries",async t=>{
  const {db,read}=setup(2);
  t.after(()=>db.close());
  const id=setJob(db,{stage,pr:42,exposed:true,merged:stage==="deploying"?next:undefined,proof:{sha:next} as Job["proof"]});
  let failed=true;
  const q=new Queue(db,read,"","",undefined,new class extends GitHub {
    override async permissions(){}
    override async inspect(){return {head:next,pr:42}}
    override async ci(){if(failed)throw new Stop("CI");return "Проверки пройдены"}
    override async live(){if(failed)throw new Stop("Pages");return {message:"Live",links:["url"]}}
  }());
  await q.tick(Infinity);
  await q.tick(Infinity);
  assert.equal(q.list()[1].blocker?.stage,"failed");
  assert.equal(q.list()[1].blocker?.resume,stage);
  if(stage==="deploying")assert.throws(()=>q.command(id,"cancel"));
  failed=false;
  await q.command(id,"retry");
  await q.tick(Infinity);
  assert.equal(jobs(db)[0].stage,stage==="deploying"?"live":"waiting");
  assert.equal(jobs(db)[0].pr,42);
  await q.close();
});

test("NS-065 cancel checks PR after lost response and cannot cancel a remote merge",async t=>{
  const {db,read}=setup(2);
  t.after(()=>db.close());
  const id=setJob(db,{stage:"creating",exposed:true,requestingPR:true});
  let merged:string|undefined;
  const q=new Queue(db,read,"","",undefined,new class extends GitHub {
    override async inspect(){return {pr:42,merged}}
  }());
  await assert.rejects(async()=>q.command(id,"cancel"),/PR открыт/);
  merged=next;
  await q.command(id,"cancel");
  assert.equal(jobs(db)[0].stage,"deploying");
  assert.ok(lockedDrafts(db).has("edition-1"));
  assert.throws(()=>q.command(id,"cancel"));
  await q.close();
});

test("NS-065 confirmed closure frees slot, cancelling waiting draft leaves first untouched",async t=>{
  const {db,read}=setup(3);
  t.after(()=>db.close());
  setJob(db,{stage:"waiting",pr:42,exposed:true});
  const q=new Queue(db,read,"","",undefined,new class extends GitHub {
    override async inspect():Promise<never>{throw new Closed("closed")}
  }());
  const [first,second]=jobs(db);
  await q.command(second.id,"cancel");
  assert.deepEqual(jobs(db)[0],first);
  await q.tick(Infinity);
  assert.equal(q.list()[0].draftId,"edition-3");
  assert.equal(read("edition-1").approval,null);
  assert.equal(read("edition-2").approval,null);
  assert.ok(read("edition-3").approval);
  await q.close();
});

for (const fast of [true,false]) test("NS-065 CI evidence with "+(fast?"targeted":"full")+" browser suite", async()=>{
  const j={branch:"release/1",pr:1,proof:{sha:next}} as Job;
  let gate=true;
  const g=new class extends GitHub {
    override async api(_:AbortSignal,path:string){
      if(path.includes("/workflows/"))return [{id:path.includes("quality")?1:2,head_sha:next,
        head_branch:j.branch,prs:[1],status:"completed",conclusion:"success"}];
      const steps=[fast?"Targeted browser checks":"Full browser checks"];
      if(gate)steps.push("Check release-only changes against the merge base");
      return [{name:path.includes("/1/")?"verify":"backend",head_sha:next,conclusion:"success",steps}];
    }
  }();
  const s=new AbortController().signal;
  assert.equal(await g.ci(j,s),"Проверки пройдены");
  gate=false;
  assert.match(await g.ci(j,s),/Нет обязательной/);
});

test("NS-065 measure real scheduler handoff after Pages Live with local doubles",async t=>{
  const {db,read}=setup(2);
  setJob(db,{stage:"deploying",merged:next,pr:85,exposed:true});
  let start=0, gap=0;
  const remote=new class extends GitHub {
    override async live(){start=performance.now();return {links:["url"],message:"Live"}}
    override async inspect(){gap=performance.now()-start;return {}}
    override async api(_:AbortSignal,path:string){return path?{sha:next}:true}
  }();
  const q=new Queue(db,read,"","",undefined,remote);
  t.after(async()=>{await q.close();db.close()});
  q.start();
  for(let n=0;n<200 && !gap;n++)await new Promise(r=>setTimeout(r,25));
  assert.ok(gap>=490);
  assert.equal(q.list()[0].needsConsent,true);
  console.log("measured Live to next inspection (ms)",Math.round(gap));
});

test("NS-065 waiting for owner survives restart, holds FIFO, cancel frees the slot",async t=>{
  const {db,read}=setup(3);
  t.after(()=>db.close());
  let main=next;
  const g=new class extends GitHub {
    override async inspect(){return {}}
    override async api(_:AbortSignal,path:string){return path?{sha:main}:true}
  }();
  const q=new Queue(db,read,"","",undefined,g);
  await q.tick(Infinity);
  main=base;
  await q.tick(Infinity);
  assert.equal(jobs(db)[1].stage,"preparing");
  assert.equal(q.list()[1].blocker?.needsConsent,true);
  await q.close();
  const again=new Queue(db,read,"","",undefined,g);
  assert.equal(again.list()[0].needsConsent,true);
  await again.command(again.list()[0].id,"cancel");
  assert.equal(again.list()[0].draftId,"edition-2");
  assert.equal(again.list()[0].position,1);
  await again.close();
});
