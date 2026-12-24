import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { buildApp } from "../server/app.ts";
import type { DraftView, ReleaseDraft } from "../src/releaseDraft.ts";

const host = "127.0.0.1:8787";
const headers = { host,origin:"http://" + host };
const png = (background:string) => sharp({create:{width:8,height:12,channels:3,background}}).png().toBuffer();
const scene = (frame:number,variant?:number) => ({
  frame, variant, status:"done", seed:42, model:"duskrose",
  png:"scene-" + String(frame).padStart(2,"0") + (variant ? "-v" + String(variant).padStart(2,"0") : "") + ".png",
});
const token = ({draftId,revision}: ReleaseDraft) => ({draftId,revision});

async function fixture(t:TestContext, frames = [scene(1,1),scene(1,2),scene(2),scene(3,1),scene(3,2)],
  extra:object = {}) {
  const root = await mkdtemp(join(tmpdir(),"Выпуск 049 "));
  const id = "release-1", collectionsDir = join(root,"collections"), folder = join(collectionsDir,id);
  await mkdir(folder,{recursive:true});
  const write = (name:string,body:object) => writeFile(join(folder,name),JSON.stringify(body));
  const manifest = {title:"Local",createdAt:"2026-01-01",frames,status:"done",releasePrivacy:"public",...extra};
  await write("collection.json",manifest);
  await write("selections.json",{"1":2});
  await write("feedback.json",{rating:5,note:"private"});
  for (const f of frames) await writeFile(join(folder,f.png),await png(f.variant === 2 ? "red" : "cyan"));
  const start = () => buildApp({ collectionsDir,runner:{} as never,comfyUrl:"http://127.0.0.1:1",port:8787 });
  let app = start();
  t.after(async () => { await app.close(); await rm(root,{recursive:true,force:true}); });
  const call = (action:string, fields:object = {}, origin=headers.origin) =>
    app.inject({method:"POST",url:"/api/drafts",headers:{host,origin},payload:{action,...fields}});
  const view = async (action:string, fields:object): Promise<DraftView> => {
    const res = await call(action,fields);
    assert.equal(res.statusCode,200,res.body);
    return res.json();
  };
  return {
    id,folder,root,write,call,view,manifest,
    restart:async () => { await app.close(); app = start(); },
    create:async () => (await view("create",{collectionId:id})).draft,
    open:(d:ReleaseDraft) => view("open",{draftId:d.draftId}),
    edit:async (d:ReleaseDraft,action:string,fields:object={}) => (await view(action,{...token(d),...fields})).draft,
    zip:async () => {
      const res = await app.inject({url:"/api/collections/"+id+"/export",headers});
      assert.equal(res.statusCode,200);
      return res.rawPayload;
    },
  };
}

test("assigned Best cannot silently fall back to the remaining variant",async t => {
  const f = await fixture(t);
  await rm(join(f.folder,scene(1,2).png));
  const d = await f.create();
  assert.deepEqual(d.picks.map(p => p.frame),[2]);
  assert.equal(d.status,"blocked");
  assert.deepEqual(d.pendingBest,[{frame:1,variant:2,reason:"missing"}]);
  await f.restart();
  assert.deepEqual((await f.open(d)).draft,d);
  const copy = await f.edit(d,"duplicate");
  assert.deepEqual(copy.pendingBest,d.pendingBest);
  const replaced = await f.edit(d,"select",{frame:1,variant:1});
  assert.deepEqual(replaced.pendingBest,[]);
  assert.equal(replaced.status,"draft");
  assert.equal(replaced.picks[1].variant,1);
  assert.equal(await readFile(join(f.folder,"selections.json"),"utf8"),'{"1":2}');
  await f.write("selections.json",{"1":1});
  await writeFile(join(f.folder,scene(1,2).png),await png("gold"));
  assert.deepEqual((await f.open(copy)).draft,copy);
  const excluded = await f.edit(copy,"remove",{frame:1});
  assert.deepEqual(excluded.pendingBest,[]);
  assert.deepEqual(excluded.picks,copy.picks);
  assert.equal(excluded.status,"draft");
});

test("unidentified legacy collection without batches requires manual selection",async t => {
  const f = await fixture(t,undefined,{releasePrivacy:undefined});
  const d = await f.create();
  assert.deepEqual(d.picks,[]);
  assert.equal(d.privacy,"unknown");
  assert.equal(d.manual,true);
  assert.equal((await f.edit(d,"select",{frame:2,variant:1})).picks.length,1);
});

test("Best warning survives multiple alternatives, no alternatives and damaged bytes",async t => {
  const f = await fixture(t,[scene(1,1),scene(1,2),scene(1,3)]);
  const best = join(f.folder,scene(1,2).png);
  await rm(best);
  const missing = await f.create();
  assert.deepEqual(missing.picks,[]);
  assert.equal(missing.pendingBest[0].variant,2);
  for (const n of [1,3]) await rm(join(f.folder,scene(1,n).png));
  const none = await f.create();
  assert.equal(none.status,"blocked");
  assert.equal(none.cover,null);
  assert.deepEqual(none.pendingBest,missing.pendingBest);
  assert.equal((await f.edit(none,"remove",{frame:1})).status,"empty");
  await writeFile(best,"broken");
  await writeFile(join(f.folder,scene(1,1).png),await png("gold"));
  const damaged = await f.create();
  assert.deepEqual(damaged.pendingBest,[{frame:1,variant:2,reason:"damaged"}]);
  assert.equal(damaged.picks.length,0);
  assert.equal((await f.call("select",{...token(damaged),frame:1,variant:2})).statusCode,400);
  assert.deepEqual((await f.open(damaged)).draft,damaged);
  const replaced = await f.edit(damaged,"select",{frame:1,variant:1});
  assert.equal(replaced.cover,1);
  assert.equal(replaced.status,"draft");
});

test("broken selections must not be interpreted as no Best",async t => {
  const f = await fixture(t,[scene(1)]);
  await writeFile(join(f.folder,"selections.json"),"{");
  assert.equal((await f.call("create",{collectionId:f.id})).statusCode,400);
});

test("legacy batch evidence, corruption and private overrides",async t => {
  const f = await fixture(t,undefined,{releasePrivacy:undefined});
  const dir = join(f.root,"batches","one");
  await mkdir(dir,{recursive:true});
  const path = join(dir,"batch-plan.json");
  const batch = {collectionIds:[f.id],status:"done",count:1,
    plans:[{concept:{title:f.manifest.title},frames:[{frame:1},{frame:2},{frame:3}]}]};
  for (const body of ["{",JSON.stringify({collectionIds:[f.id]}),JSON.stringify({...batch,plans:[]})]) {
    await writeFile(path,body);
    const unknown = await f.create();
    assert.equal(unknown.privacy,"unknown");
    assert.deepEqual(unknown.picks,[]);
  }
  await writeFile(path,JSON.stringify(batch));
  const ordinary = await f.create();
  assert.equal(ordinary.privacy,"public");
  assert.equal(ordinary.picks.length,2);
  const another = join(f.root,"batches","two");
  await mkdir(another);
  for (const flags of [{customCollection:true},{hasReference:true},{private:true}]) {
    await writeFile(join(another,"batch-plan.json"),JSON.stringify({...batch,...flags}));
    const order = await f.create();
    assert.equal(order.privacy,"private");
    assert.deepEqual(order.picks,[]);
    assert.equal((await f.edit(order,"select",{frame:2,variant:1})).picks.length,1);
  }
  await f.write("collection.json",{...f.manifest,releasePrivacy:"public"});
  assert.equal((await f.create()).privacy,"private");
  await rm(join(another,"batch-plan.json"));
  await f.write("collection.json",{...f.manifest,hasReference:true});
  assert.equal((await f.create()).privacy,"private");
  await f.write("collection.json",{...f.manifest,releasePrivacy:"private"});
  assert.equal((await f.create()).privacy,"private");
  assert.deepEqual((await f.open(ordinary)).draft,ordinary);
});

test("pre-review schema 1 drafts keep their picks, revision and cover without new preselection",async t => {
  const f = await fixture(t);
  const {privacy,pendingBest,...old} = await f.create();
  assert.equal(privacy,"public");
  assert.deepEqual(pendingBest,[]);
  const db = new DatabaseSync(join(f.root,"release-drafts.sqlite"));
  const body = JSON.stringify(old);
  db.prepare("UPDATE drafts SET body=?,checksum=? WHERE id=?").run(body,createHash("sha256").update(body).digest("hex"),old.draftId);
  db.close();
  await f.write("selections.json",{"1":1});
  await f.restart();
  const d = (await f.view("open",{draftId:old.draftId})).draft;
  assert.deepEqual(d.picks,old.picks);
  assert.equal(d.revision,old.revision);
  assert.equal(d.cover,old.cover);
  assert.equal((await f.edit(d,"remove",{frame:1})).picks.length,1);
});

test("offline Best, single, ambiguous, subset, reorder, cover, restart, duplicate and ZIP independence",async t => {
  const f = await fixture(t);
  const zip = await f.zip();
  const original = await f.create();
  assert.deepEqual(original.picks.map(p => [p.frame,p.variant]),[[1,2],[2,1]]);
  assert.equal(original.cover,1);
  assert.match(original.picks[0].sha256,/^[a-f0-9]{64}$/);
  let d = await f.edit(original,"select",{frame:3,variant:1});
  d = await f.edit(d,"select",{frame:1,variant:1});
  d = await f.edit(d,"move",{frame:3,direction:-1});
  d = await f.edit(d,"cover",{frame:3});
  assert.deepEqual(d.picks.map(p => p.frame),[1,3,2]);
  assert.equal(d.cover,3);
  await f.restart();
  assert.deepEqual((await f.open(d)).draft,d);
  let copy = await f.edit(d,"duplicate");
  assert.notEqual(copy.draftId,d.draftId);
  assert.deepEqual(copy.picks,d.picks);
  copy = await f.edit(copy,"remove",{frame:3});
  assert.equal(copy.cover,1);
  copy = await f.edit(copy,"remove",{frame:1});
  assert.equal(copy.picks.length,1);
  copy = await f.edit(copy,"remove",{frame:2});
  assert.equal(copy.status,"empty");
  assert.equal(copy.cover,null);
  assert.equal((await f.call("delete",token(copy))).statusCode,200);
  assert.deepEqual((await f.open(d)).draft,d);
  assert.equal((await f.call("list")).json().length,1);
  assert.deepEqual(await f.zip(),zip);
  assert.equal(await readFile(join(f.folder,"feedback.json"),"utf8"),'{"rating":5,"note":"private"}');
});

test("extended Standard and Wallpaper, numeric order, old variants, later Best and regeneration",async t => {
  for (const resolutionProfile of ["standard","wallpaper"]) {
    const frames = [12,2,11,9,10,1].map(n => scene(n));
    const f = await fixture(t,frames,{frameCount:12,generation:{resolutionProfile}});
    await f.write("selections.json",{});
    const d = await f.create();
    assert.deepEqual(d.picks.map(p => p.frame),[1,2,9,10,11,12]);
    const added = scene(10,2);
    await writeFile(join(f.folder,added.png),await png("gold"));
    await f.write("collection.json",{...f.manifest,frames:[added,...frames]});
    await f.write("selections.json",{"10":2});
    assert.deepEqual((await f.open(d)).draft,d);
    assert.equal((await f.create()).picks[3].variant,2);
  }
});

test("changed, corrupt and missing files block a draft until acknowledged or removed",async t => {
  const f = await fixture(t);
  let d = await f.create();
  const path = join(f.folder,scene(1,2).png);
  // Simulate an approval persisted by a later editor.
  const db = new DatabaseSync(join(f.root,"release-drafts.sqlite"));
  const body = JSON.stringify({...d,approval:"old"});
  db.prepare("UPDATE drafts SET body=?,checksum=? WHERE id=?").run(body,createHash("sha256").update(body).digest("hex"),d.draftId);
  db.close();
  await writeFile(path,await png("yellow"));
  const replaced = await f.open(d);
  assert.equal(replaced.draft.status,"blocked");
  assert.equal(replaced.draft.approval,null);
  assert.match(replaced.problems[1],/заменён/);
  assert.deepEqual(replaced.draft.picks,d.picks);
  d = await f.edit(replaced.draft,"select",{frame:1,variant:2});
  assert.equal(d.status,"draft");
  assert.notEqual(d.picks[0].sha256,replaced.draft.picks[0].sha256);
  await writeFile(path,"not a png");
  const corrupt = await f.open(d);
  assert.match(corrupt.problems[1],/повреждено/);
  assert.equal((await f.call("select",{...token(corrupt.draft),frame:1,variant:2})).statusCode,400);
  d = await f.edit(corrupt.draft,"select",{frame:1,variant:1});
  await rm(join(f.folder,scene(2).png));
  const missing = await f.open(d);
  assert.match(missing.problems[2],/отсутствует/);
  assert.equal((await f.edit(missing.draft,"remove",{frame:2})).status,"draft");
});

test("private order and historical batch with reference require manual opt-in",async t => {
  const f = await fixture(t);
  await f.write("collection.json",{...f.manifest,generation:{customCollection:true,theme:"private order"}});
  const d = await f.create();
  assert.equal(d.manual,true);
  assert.equal(d.picks.length,0);
  assert.ok(!JSON.stringify(await f.open(d)).includes("private order"));
  assert.equal((await f.edit(d,"select",{frame:1,variant:2})).picks.length,1);
  const batch = join(f.root,"batches","old");
  await mkdir(batch,{recursive:true});
  await writeFile(join(batch,"batch-plan.json"),JSON.stringify({collectionIds:[f.id],hasReference:true}));
  await f.write("collection.json",f.manifest);
  assert.equal((await f.create()).status,"empty");
});

test("reject arbitrary paths, extra fields, foreign origin and unlisted variants",async t => {
  const f = await fixture(t);
  for (const collectionId of ["..",".","../escape","a/b","C:\\file","https://example.org",null])
    assert.equal((await f.call("create",{collectionId})).statusCode,400);
  assert.equal((await f.call("list",{},"http://example.org")).statusCode,403);
  const d = await f.create();
  for (const fields of [{frame:1,variant:2,path:"x"},{frame:1,variant:99},{frame:"1",variant:1}])
    assert.equal((await f.call("select",{...token(d),...fields})).statusCode,400);
  await f.write("collection.json",{...f.manifest,frames:[{...scene(2),png:"../outside.png"}]});
  const result = await f.open(d);
  assert.equal(result.options.length,0);
  assert.equal(result.draft.status,"blocked");
});

test("two simultaneous edits cannot overwrite each other, stale delete refused",async t => {
  const f = await fixture(t);
  const d = await f.create();
  const responses = await Promise.all([1,2].map(variant => f.call("select",{...token(d),frame:3,variant})));
  assert.deepEqual(responses.map(r => r.statusCode).sort(),[200,409]);
  assert.equal((await f.call("delete",token(d))).statusCode,409);
  assert.equal((await f.call("duplicate",token(d))).statusCode,409);
  assert.equal((await f.open(d)).draft.revision,d.revision+1);
});

test("interrupted SQLite transaction rolls back and one corrupt row does not hide others",async t => {
  const f = await fixture(t);
  const d = await f.create(), other = await f.create();
  const db = new DatabaseSync(join(f.root,"release-drafts.sqlite"));
  db.exec("BEGIN; DELETE FROM drafts");
  db.close();
  assert.deepEqual((await f.open(d)).draft,d);
  const bad = new DatabaseSync(join(f.root,"release-drafts.sqlite"));
  const body = JSON.stringify({...d,cover:77});
  bad.prepare("UPDATE drafts SET body=?,checksum=? WHERE id=?").run(body,createHash("sha256").update(body).digest("hex"),d.draftId);
  bad.close();
  assert.equal((await f.call("open",{draftId:d.draftId})).statusCode,422);
  assert.equal((await f.call("list")).json().filter((r:{broken:boolean}) => r.broken).length,1);
  assert.deepEqual((await f.open(other)).draft,other);
});
