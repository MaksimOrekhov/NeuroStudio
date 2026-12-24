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
  const manifest = {title:"Local",createdAt:"2026-01-01",frames,status:"done",...extra};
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
