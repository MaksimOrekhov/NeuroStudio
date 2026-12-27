import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Queue, initQueue, enqueue, jobs, hash, lockedDrafts, type Job } from "../server/publication.ts";
import { GitHub } from "../server/releaseRemote.ts";
import { Closed } from "../server/publicationGuard.ts";
import { Failure, repository } from "../server/publishing.ts";
import type { ReleaseDraft } from "../src/releaseDraft.ts";

const base = "1".repeat(40), head = "2".repeat(40), merge = "3".repeat(40);
type State = Awaited<ReturnType<GitHub["inspect"]>>;
const pushed = {
  stage: "creating", exposed: true, pushed: true, requestingPR: false,
  proof: { sha: head, files: ["catalog"] } as Job["proof"],
} as const;

function fixture(t: TestContext, patch: Partial<Job>, count = 2) {
  const root = mkdtempSync(join(tmpdir(), "ns065-check-"));
  const file = join(root, "queue.sqlite");
  let db = new DatabaseSync(file);
  initQueue(db);
  db.exec("CREATE TABLE drafts(id TEXT PRIMARY KEY,body TEXT,revision INTEGER,checksum TEXT)");
  const ids = Array.from({length:count}, (_, index) => {
    const draftId = "edition-" + index;
    const d = {draftId, revision:2, picks:[], approval:{
      mode:"manual", repository, revision:1, base, content:"content", reviewId:"preview",
      rights:true, publicOnly:true, at:"now", assignmentHash:hash("a"),
    }} as unknown as ReleaseDraft;
    const body = JSON.stringify(d);
    db.prepare("INSERT INTO drafts VALUES(?,?,?,?)").run(draftId,body,2,hash(body));
    return enqueue(db,d,"a",draftId);
  });
  const first = () => jobs(db)[0];
  const body = JSON.stringify({...first(),...patch});
  db.prepare("UPDATE publications SET body=?,checksum=? WHERE id=?").run(body,hash(body),ids[0]);
  const calls = {inspect:0, prepare:0, push:0, create:0, live:0};
  const remote = new class extends GitHub {
    result: (j:Job,s:AbortSignal) => Promise<State> = async () => ({head});
    override async inspect(j:Job,s:AbortSignal) { calls.inspect++; return this.result(j,s); }
    override async permissions() {}
    override async ci() { return "Проверки пройдены"; }
    onPush = async () => {};
    onCreate = async (): Promise<number> => { throw Error("lost PR response"); };
    override async push() { calls.push++; await this.onPush(); }
    override async create() { calls.create++; return this.onCreate(); }
    override async live() { calls.live++; return {message:"Live",links:["url"]}; }
  }();
  class Trial extends Queue {
    override async check(): ReturnType<Queue["check"]> {
      return {} as Awaited<ReturnType<Trial["check"]>>;
    }
    override async prepare(j: Job,s: AbortSignal) {
      calls.prepare++;
      await this.push("stub",j,pushed.proof!,s);
    }
  }
  const read = (id:string) => JSON.parse(String(db.prepare("SELECT body FROM drafts WHERE id=?").get(id)!.body));
  const open = () => new Trial(db, read, "", "", undefined, remote);
  let q = open();
  t.after(async () => {
    await q.close();
    db.close();
    rmSync(root,{recursive:true,force:true});
  });
  return {
    ids, calls, remote, first,
    get q() { return q; },
    async restart() {
      await q.close();
      db.close();
      db = new DatabaseSync(file);
      q = open();
    },
    expect(stage: string, inspect: number, create = 0, live = 0, push = 0) {
      const row = first();
      assert.equal(row.stage,stage);
      assert.equal(lockedDrafts(db).has(row.draftId),stage!=="cancelled");
      assert.equal(!!read(row.draftId).approval,stage!=="cancelled");
      assert.deepEqual(q.list().filter(x=>x.position).map(x=>x.id),
        ["live","cancelled"].includes(stage) ? ids.slice(1) : ids);
      assert.deepEqual(calls,{inspect,prepare:push,push,create,live});
      if (patch.proof) assert.deepEqual(row.proof,patch.proof);
    },
  };
}

test("NS-065 P2.1 inspect an exposed branch even before the local PR request",async t=>{
  const f=fixture(t,pushed,10);
  f.remote.result=async()=>({pr:42,merged:merge});
  await f.q.command(f.ids[0],"cancel");
  console.log("P2.1",f.calls.inspect,f.first().stage,f.q.list()[0].draftId);
  await f.restart();
  f.expect("deploying",1);
  assert.throws(()=>f.q.command(f.ids[0],"cancel"));
  await f.q.tick(Infinity);
  f.expect("live",1,0,1);
});

test("NS-065 P2.2 lost create reply, branch visible first, PR merged later",async t=>{
  const f=fixture(t,pushed);
  await f.q.tick(1000);
  assert.equal(f.calls.create,1);
  await f.q.command(f.ids[0],"cancel");
  console.log("P2.2",f.calls.inspect,f.first().stage,f.q.list()[0].draftId);
  await f.restart();
  f.expect("reconciling",2,1);
  f.remote.result=async()=>({pr:42,merged:merge});
  await f.q.tick(f.first().due);
  f.expect("deploying",3,1);
});

function gate() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return {wait,release};
}
const unknownPR = {...pushed, requestingPR:true};

test("local cancellation never contacts GitHub and skips only the selected row", async t=>{
  const f=fixture(t,{},10);
  await f.q.command(f.ids[4],"cancel");
  await f.restart();
  assert.deepEqual(f.q.list().filter(x=>x.position).map(x=>x.id),f.ids.filter((_,i)=>i!==4));
  assert.equal(f.q.list().find(x=>x.id===f.ids[4])?.stage,"cancelled");
  assert.equal(f.calls.inspect,0);
  f.ids.splice(4,1);
  await f.q.command(f.ids[0],"cancel");
  await f.restart();
  f.expect("cancelled",0);
});

for (const deleted of [false,true]) test("cancel after push, deleted branch = "+deleted,async t=>{
  const f=fixture(t,pushed,10);
  f.remote.result=async()=>deleted?{}:{head};
  await f.q.command(f.ids[0],"cancel");
  await f.restart();
  f.expect("cancelled",1);
});

for(const lost of [false,true]) test("cancel "+(lost?"after lost push response":"during push with late success"), async t=>{
  const f=fixture(t,{});
  const started=gate(), done=gate();
  f.remote.result=async()=>({});
  f.remote.onPush=async()=>{
    started.release();
    await done.wait;
    if(lost) throw Error("lost push");
  };
  const task=f.q.tick(1000);
  await started.wait;
  if(!lost) await f.q.command(f.ids[0],"cancel");
  done.release();
  await task;
  if(lost) await f.q.command(f.ids[0],"cancel");
  else await f.q.tick(2000);
  await f.restart();
  f.expect("reconciling",2,0,0,1);
  assert.equal(f.first().recovery?.operation,"push");
  assert.equal(f.first().proof?.sha,head);
  f.remote.result=async()=>({head});
  await f.q.tick(f.first().due);
  f.expect("cancelled",3,0,0,1);
});

test("cancel while creating PR never lets a late response overwrite the saved intent",async t=>{
  const f=fixture(t,pushed);
  const started=gate(), done=gate();
  f.remote.onCreate=async()=>{started.release();await done.wait;return 42;};
  const task=f.q.tick(1000);
  await started.wait;
  await f.q.command(f.ids[0],"cancel");
  done.release();
  await task;
  await f.restart();
  f.expect("reconciling",1,1);
  assert.equal(f.first().recovery?.operation,"create");
  f.remote.result=async()=>({pr:42,head});
  await f.q.tick(2000);
  f.expect("reconciling",2,1);
  assert.equal(f.first().pr,42);
  assert.equal(f.first().recovery?.open,true);
  f.remote.result=async()=>{throw new Closed("closed");};
  await f.q.command(f.ids[0],"verify");
  f.expect("cancelled",3,1);
});

test("manual PR is held open until confirmed closed without merge",async t=>{
  const f=fixture(t,pushed);
  f.remote.result=async()=>({head,pr:7});
  await assert.rejects(async()=>f.q.command(f.ids[0],"cancel"),/PR открыт/);
  await f.restart();
  f.expect("reconciling",1);
  assert.equal(f.first().pr,7);
  assert.throws(()=>f.q.command(f.ids[0],"resolve"));
  f.remote.result=async()=>{throw new Closed("closed");};
  await f.q.command(f.ids[0],"verify");
  f.expect("cancelled",2);
});

for(const n of [1,3]) test("PR becomes visible after "+n+" empty responses, no repeated POST",async t=>{
  const f=fixture(t,pushed);
  await f.q.tick(100);
  await f.restart();
  f.expect("reconciling",1,1);
  let now=100;
  for(let i=0;i<n;i++){
    await f.q.tick(now);
    f.expect("reconciling",i+2,1);
    now+=3000*2**i;
    assert.equal(f.first().due,now);
    await f.restart();
    await f.q.tick(now-1);
    f.expect("reconciling",i+2,1);
  }
  f.remote.result=async()=>({head,pr:42});
  await f.q.tick(now);
  f.expect("checking",n+2,1);
  await f.q.tick(Infinity);
  f.expect("waiting",n+3,1);
});

test("legacy exposed row without request marker never repeats a possible create",async t=>{
  const f=fixture(t,{...pushed,requestingPR:undefined});
  await f.restart();
  await f.q.tick(1000);
  f.expect("reconciling",1);
  assert.equal(f.first().recovery?.operation,"create");
  await f.restart();
  f.remote.result=async()=>({pr:9,merged:merge});
  await f.q.tick(4000);
  f.expect("deploying",2);
});

for(const [name,error] of [
  ["offline",new Error("offline")],["403",new Failure("rights")],
  ["429",new Failure("limit")],["5xx",new Failure("github")],
] as const) test("GitHub "+name+" preserves proof and lock until positive read",async t=>{
  const f=fixture(t,pushed);
  f.remote.result=async()=>{throw error;};
  await f.q.command(f.ids[0],"cancel");
  await f.restart();
  f.expect("reconciling",1);
  assert.equal(f.first().recovery?.absent,0);
  f.remote.result=async()=>({merged:merge,pr:42});
  await f.q.tick(f.first().due);
  f.expect("deploying",2);
});

test("double cancellation, retry and timer cannot race a remote read",async t=>{
  const f=fixture(t,pushed);
  const started=gate(), done=gate();
  f.remote.result=async()=>{started.release();await done.wait;return {merged:merge,pr:19};};
  const operation=f.q.command(f.ids[0],"cancel");
  await started.wait;
  for(const action of ["cancel","retry","verify","resolve"])
    assert.throws(()=>f.q.command(f.ids[0],action));
  await f.q.tick(Infinity);
  f.expect("reconciling",1);
  done.release();
  await operation;
  await f.restart();
  f.expect("deploying",1);
});

test("timer response racing cancellation cannot publish or restore stale progress",async t=>{
  const f=fixture(t,pushed);
  const started=gate(), done=gate();
  f.remote.result=async()=>{started.release();await done.wait;return {head};};
  const running=f.q.tick(1000);
  await started.wait;
  await f.q.command(f.ids[0],"cancel");
  done.release();
  await running;
  await f.restart();
  f.expect("reconciling",1);
  await f.q.tick(2000);
  f.expect("cancelled",2);
});

test("wrong head never counts as a negative result",async t=>{
  const f=fixture(t,pushed);
  f.remote.result=async()=>({head:base});
  await f.q.command(f.ids[0],"cancel");
  await f.restart();
  f.expect("reconciling",1);
  assert.equal(f.first().recovery?.paused,true);
  assert.throws(()=>f.q.command(f.ids[0],"resolve"));
});

for(const outcome of ["absent","merged","offline"] as const)
test("bounded reconciliation, manual fresh read: "+outcome,async t=>{
  const f=fixture(t,unknownPR);
  await f.q.command(f.ids[0],"cancel");
  assert.throws(()=>f.q.command(f.ids[0],"resolve"));
  for(let i=1;i<5;i++){
    const due=f.first().due;
    await f.restart();
    await f.q.tick(due-1);
    f.expect("reconciling",i);
    await f.q.tick(due);
  }
  await f.restart();
  assert.ok(f.first().recovery?.paused);
  await f.q.tick(Infinity);
  f.expect("reconciling",5);
  f.remote.result=async()=>{
    if(outcome==="offline")throw new Failure("github");
    return outcome==="merged"?{merged:merge,pr:88}:{head};
  };
  await f.q.command(f.ids[0],"resolve");
  await f.restart();
  f.expect(outcome==="offline"?"reconciling":outcome==="merged"?"deploying":"cancelled",6);
  if(outcome==="offline")assert.throws(()=>f.q.command(f.ids[0],"resolve"));
});

test("main changes during reconciliation, an open PR blocks until the verified merge",async t=>{
  const f=fixture(t,unknownPR);
  // Exercise the real read-only inspection logic against a simulated GitHub API.
  let visible=false, merged=false, reads=0;
  const g=new class extends GitHub {
    override async api(_:AbortSignal,path:string) {
      reads++;
      if(path.startsWith("/pulls?")) return visible?[33]:[];
      if(path.startsWith("/git/"))return [{ref:"refs/heads/"+f.first().branch,sha:head}];
      assert.equal(path,"/pulls/33");
      return {number:33,merged_at:merged?"2026-03-01T10:00:00Z":null,
        repo:repository,target:repository,branch:f.first().branch,head,base:"main",
        baseSha:"4".repeat(40),state:merged?"closed":"open",merged,merge_commit_sha:merged?merge:null,
        commits:1,draft:false};
    }
  }();
  f.remote.result=(j,s)=>g.inspect(j,s);
  await f.q.command(f.ids[0],"cancel");
  f.expect("reconciling",1);
  visible=true;
  await f.q.tick(f.first().due);
  await f.restart();
  f.expect("reconciling",2);
  assert.ok(f.first().recovery?.paused);
  assert.equal(f.first().approval.base,base);
  assert.equal(f.first().pr,33);
  assert.throws(()=>f.q.command(f.ids[0],"resolve"));
  merged=true;
  await f.q.command(f.ids[0],"verify");
  f.expect("deploying",3);
  assert.equal(reads,6);
});

test("cancel after several negative reads preserves FIFO until a later manual PR closes",async t=>{
  const f=fixture(t,unknownPR,10);
  await f.q.command(f.ids[0],"cancel");
  for(let n=2;n<=3;n++){
    await f.restart();
    await f.q.tick(f.first().due);
    f.expect("reconciling",n);
  }
  f.remote.result=async()=>({head,pr:55});
  await f.q.tick(f.first().due);
  f.expect("reconciling",4);
  assert.equal(f.first().pr,55);
  assert.throws(()=>f.q.command(f.ids[0],"resolve"));
  f.remote.result=async()=>{throw new Closed("closed");};
  await f.restart();
  await f.q.command(f.ids[0],"verify");
  f.expect("cancelled",5);
});

test("exhausted create recovery never posts again even on manual recheck",async t=>{
  const f=fixture(t,pushed);
  await f.q.tick(0);
  for(let n=0;n<5;n++)await f.q.tick(f.first().due);
  await f.restart();
  await f.q.tick(Infinity);
  f.expect("reconciling",6,1);
  assert.throws(()=>f.q.command(f.ids[0],"retry"));
  await f.q.command(f.ids[0],"verify");
  f.expect("reconciling",7,1);
  await f.q.command(f.ids[0],"cancel");
  f.expect("reconciling",8,1);
  f.remote.result=async()=>({head,pr:67});
  await f.q.command(f.ids[0],"resolve");
  f.expect("reconciling",9,1);
  assert.equal(f.first().pr,67);
});
