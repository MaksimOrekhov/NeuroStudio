import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { draftRoutes } from "../server/drafts.ts";
import { Queue, initQueue, enqueue, jobs, hash, lockedDrafts, type Job } from "../server/publication.ts";
import { GitHub } from "../server/releaseRemote.ts";
import { repository } from "../server/publishing.ts";
import type { ReleaseDraft } from "../src/releaseDraft.ts";

const original = "1".repeat(40), changed = "2".repeat(40), merge = "3".repeat(40);
const time = "2026-03-01T10:00:00Z";
const merged = { merged:true, merged_at:time, merge_commit_sha:merge };
const proof = { sha:original, files:["catalog"], entry:{ release:{id:"first"} }, assets:[], routes:[] };

function fixture(t: TestContext, count = 2) {
  const root = mkdtempSync(join(tmpdir(), "ns065-closed-"));
  const file = join(root, "release-drafts.sqlite");
  let db = new DatabaseSync(file);
  initQueue(db);
  db.exec("CREATE TABLE drafts(id TEXT PRIMARY KEY,body TEXT,revision INTEGER,checksum TEXT)");
  const ids = Array.from({length:count}, (_, index) => {
    const d = {
      schema:1, draftId:randomUUID(), revision:2, collectionId:"local", createdAt:time, updatedAt:time,
      manual:true, privacy:"public", pendingBest:[], status:"draft", cover:1,
      picks:[{frame:1,variant:2,sha256:hash("picked")}], metadata:{title:"Edited by owner"},
      approval:{mode:"manual", repository, revision:1, base:"a".repeat(40), content:"content",
        reviewId:"preview", rights:true, publicOnly:true, at:time, assignmentHash:hash("a")},
    } as unknown as ReleaseDraft;
    const body = JSON.stringify(d);
    db.prepare("INSERT INTO drafts VALUES(?,?,?,?)").run(d.draftId,body,2,hash(body));
    return enqueue(db,d,"a","Edition "+index);
  });
  const first = () => jobs(db)[0];
  const body = JSON.stringify({...first(), stage:"checking", exposed:true, pushed:true, requestingPR:true, pr:42, proof});
  db.prepare("UPDATE publications SET body=?,checksum=? WHERE id=?").run(body,hash(body),ids[0]);
  const read = (id = first().draftId) => JSON.parse(String(db.prepare("SELECT body FROM drafts WHERE id=?").get(id)!.body));
  const before = read();
  const api = new class extends GitHub {
    numbers = [42];
    detail: Record<string,unknown> = {number:42, repo:repository, target:repository, branch:first().branch,
      base:"main", head:changed, state:"closed", merged:false, merged_at:null, merge_commit_sha:null, commits:2};
    reads = 0;
    unexpected: string[] = [];
    onRead = async () => {};
    override async api(_: AbortSignal, path:string, filter?:string, data?:object) {
      this.reads++;
      if (!data && path.startsWith("/pulls?state=all&head=")) {
        await this.onRead();
        return this.numbers;
      }
      if (!data && path === "/pulls/42") return this.detail;
      this.unexpected.push(path);
      throw Error("Unexpected request");
    }
    override async push() { this.unexpected.push("push"); }
    override async create() { this.unexpected.push("create"); return 99; }
  }();
  class Trial extends Queue {
    override async prepare() { api.unexpected.push("import"); }
  }
  const open = () => new Trial(db, read, root, root, undefined, api);
  let q = open();
  t.after(async () => {
    await q.close();
    db.close();
    rmSync(root,{recursive:true,force:true});
    assert.deepEqual(api.unexpected,[]);
  });
  return {
    api, first, read, root, ids,
    get q() { return q; },
    cancel: () => q.command(ids[0],"cancel"),
    verify: () => q.command(ids[0],"verify"),
    async restart() {
      await q.close();
      db.close();
      db = new DatabaseSync(file);
      q = open();
    },
    expect(stage: Job["stage"], reads:number) {
      const row = first(), cancelled = stage==="cancelled";
      assert.equal(row.stage,stage);
      assert.deepEqual(row.proof,proof);
      assert.equal(row.pr,42);
      assert.equal(lockedDrafts(db).has(row.draftId),!cancelled);
      const draft = read();
      assert.deepEqual(draft, cancelled ? {...before, approval:null, updatedAt:draft.updatedAt, revision:3} : before);
      assert.deepEqual(q.list().filter(x=>x.position).map(x=>x.id),cancelled ? ids.slice(1) : ids);
      if (!cancelled || count>1) assert.equal(q.list()[0].position,1);
      assert.equal(api.reads,reads);
      assert.deepEqual(api.unexpected,[]);
    },
  };
}

test("NS-065 R3 closed PR with a changed SHA releases the first of ten and survives restart", async t => {
  const f = fixture(t,10);
  await f.cancel();
  await f.restart();
  for (let i=0; i<3 && f.first().recovery?.paused; i++) await f.verify();
  console.log("R3", f.first().stage, f.first().recovery, f.q.list().find(j=>j.id===f.ids[1])?.position, f.api.reads);
  f.expect("cancelled",2);
  assert.throws(f.cancel);
  await f.restart();
  f.expect("cancelled",2);
});

test("NS-065 R3 closed PR with the approved SHA", async t => {
  const f = fixture(t);
  f.api.detail.head = original;
  await f.cancel();
  f.expect("cancelled",2);
});

test("NS-065 R3 multiple commits, restart before cancellation and persisted divergence", async t => {
  const f = fixture(t);
  f.api.detail.commits = 6;
  await f.restart();
  await f.cancel();
  await f.restart();
  f.expect("cancelled",2);
  assert.deepEqual(f.first().divergence,{head:changed});
  assert.match(f.first().message!,/SHA/);
});

test("NS-065 R3 a background read cannot approve a different commit or silently cancel", async t => {
  const f = fixture(t);
  await f.q.tick();
  f.expect("review",2);
  assert.equal(f.first().reconcile,true);
  await f.restart();
  await f.cancel();
  f.expect("cancelled",4);
});

test("NS-065 R3 open with changed head, then closed during manual verification", async t => {
  const f = fixture(t);
  f.api.detail.state = "open";
  await f.cancel();
  await f.restart();
  f.expect("reconciling",2);
  assert.match(f.first().message!,/открыт.*SHA/);
  assert.throws(()=>f.q.command(f.ids[0],"resolve"));
  f.api.detail.state = "closed";
  await f.verify();
  f.expect("cancelled",4);
});

test("NS-065 R3 merge with approved head still requires deployment verification", async t => {
  const f = fixture(t);
  Object.assign(f.api.detail,merged,{head:original});
  await f.cancel();
  await f.restart();
  f.expect("deploying",2);
  assert.equal(f.first().merged,merge);
  assert.throws(f.cancel);
});

test("NS-065 R3 changed merge stays blocked even if the API later denies it", async t => {
  const f = fixture(t);
  Object.assign(f.api.detail,merged);
  await f.cancel();
  await f.restart();
  f.expect("reconciling",2);
  assert.deepEqual(f.first().divergence,{head:changed,merge});
  assert.match(f.first().message!,/слит.*SHA.*вручную/);
  assert.equal(f.first().merged,undefined);
  Object.assign(f.api.detail,{merged:false, merged_at:null, merge_commit_sha:null});
  await f.verify();
  f.expect("reconciling",4);
  assert.throws(()=>f.q.command(f.ids[0],"resolve"));
  Object.assign(f.api.detail,merged,{merge_commit_sha:"4".repeat(40),head:original});
  await f.verify();
  f.expect("reconciling",6);
  Object.assign(f.api.detail,merged);
  await f.verify();
  f.expect("deploying",8);
  assert.equal(f.first().merged,merge);
});

for (const [name, patch] of Object.entries({
  "foreign source":{repo:"fork/repo"}, "foreign target":{target:"fork/repo"},
  "other branch":{branch:"release/other"}, "different base":{base:"staging"},
  "other PR detail":{number:43}, "missing number":{number:undefined},
  "missing head":{head:null}, "invalid head":{head:"invalid"},
  "missing state":{state:null}, "missing merged":{merged:undefined},
  "invalid boolean":{merged:"false"}, "missing merge timestamp field":{merged_at:undefined},
  "inconsistent timestamp":{merged_at:time}, "open merged":{...merged,state:"open",head:original},
  "missing merge SHA":{...merged,merge_commit_sha:null,head:original},
})) test("NS-065 R3 reject "+name,async t=>{
  const f = fixture(t);
  Object.assign(f.api.detail,patch);
  await f.cancel();
  await f.restart();
  f.expect("reconciling",2);
  assert.equal(f.first().recovery?.paused,true);
  assert.equal(f.first().recovery?.absent,0);
  assert.throws(()=>f.q.command(f.ids[0],"resolve"));
});

for (const numbers of [[43],[42,43],[]]) test("NS-065 R3 reject PR list "+JSON.stringify(numbers), async t=>{
  const f = fixture(t);
  f.api.numbers = numbers;
  await f.cancel();
  f.expect("reconciling",1);
  assert.equal(f.first().recovery?.paused,true);
});

test("NS-065 R3 offline cancellation keeps evidence until GitHub recovers",async t=>{
  const f = fixture(t);
  f.api.onRead = async()=>{ throw Error("offline"); };
  await f.cancel();
  await f.restart();
  f.expect("reconciling",1);
  f.api.onRead = async()=>{};
  await f.q.tick(f.first().due);
  f.expect("cancelled",3);
});

test("NS-065 R3 cancellation supersedes a concurrent background inspection",async t=>{
  const f = fixture(t);
  let release!: () => void;
  const gate = new Promise<void>(resolve=>{release=resolve;});
  f.api.onRead = () => gate;
  const running = f.q.tick();
  assert.equal(f.api.reads,1);
  await f.cancel();
  release();
  await running;
  f.expect("reconciling",2);
  await f.q.tick();
  f.expect("cancelled",4);
  await f.restart();
  f.expect("cancelled",4);
});

test("NS-065 R3 released draft can be edited over HTTP without republishing",async t=>{
  const f = fixture(t,1);
  await f.cancel();
  f.expect("cancelled",2);
  const app = Fastify();
  draftRoutes(app,join(f.root,"collections"),join(f.root,"batches"),f.root,undefined,undefined,f.api);
  try {
    const d = f.read();
    const res = await app.inject({method:"POST",url:"/api/drafts",headers:{host:"localhost",origin:"http://localhost"},
      payload:{action:"date",draftId:d.draftId,revision:d.revision,publishedAt:"2026-03-02"}});
    assert.equal(res.statusCode,200,res.body);
    const saved = f.read();
    assert.equal(saved.publishedAt,"2026-03-02");
    assert.equal(saved.revision,4);
    assert.deepEqual(saved.metadata,d.metadata);
    assert.deepEqual(saved.picks,d.picks);
    assert.equal(saved.approval,null);
    assert.deepEqual(f.q.list().map(j=>j.stage),["cancelled"]);
    assert.equal(f.api.reads,2);
  } finally { await app.close(); }
});
