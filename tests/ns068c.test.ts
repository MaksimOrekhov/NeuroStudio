import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { DesktopStore, workerError, type Processor } from "../server/desktopExport.ts";
import { desktopRoutes } from "../server/desktopRoutes.ts";
import { io } from "../src/persistence.ts";
import { deferred, errno } from "./fixtures/reliability.ts";

const file = "scene-01.png", id = "desktop", url = "/api/collections/desktop/desktop";
const signal = new AbortController().signal;
async function fixture(t: TestContext, processor?: Processor) {
  const root = await mkdtemp(join(tmpdir(),"ns068c-"));
  t.after(() => rm(root,{recursive:true,force:true}));
  const dir = join(root,"collections"), folder = join(dir,id), source = join(folder,file);
  await mkdir(folder,{recursive:true});
  const manifest = (mode:string, resolutionProfile="desktop") => writeFile(join(folder,"collection.json"),
    JSON.stringify({status:"done",frameCount:1,frames:[{frame:1,variant:1,status:"done",png:file}],
      generation:{contentMode:mode,resolutionProfile}}));
  await manifest("character");
  // Exercise the file protocol with opaque byte fixtures, never a GPU or a model.
  await writeFile(source,"original");
  const calls: string[] = [];
  const processImage: Processor = processor ?? (async (input,params) => {
    calls.push(params.method);
    return { data: Buffer.from(input.toString()+JSON.stringify(params)) };
  });
  const create = () => new DesktopStore(dir,processImage,async()=>{});
  const store = create();
  const app = Fastify();
  desktopRoutes(app,store,()=>false);
  t.after(()=>app.close());
  const post = (kind:string) => app.inject({method:"POST",url,payload:{file,kind}});
  return {app,post,store,source,dir,create,manifest,calls};
}

test("NS-068C QHD is byte-identical; no UHD work for default downloads; strict NDV metadata",async t=>{
  const {post,app,calls,source,manifest}=await fixture(t);
  const a=(await post("qhd")).json(), b=(await post("fullHd")).json();
  assert.equal(a.media.method,"original");
  assert(!("sourceSha256" in a.media));
  assert.equal(b.media.sourceSha256,a.media.sha256);
  assert.match(a.media.sha256,/^[a-f0-9]{64}$/);
  assert.equal(a.media.bytes,8);
  assert.equal(b.media.width,1920);
  assert.equal((await app.inject(url+"?refs="+a.ref)).body,"original");
  const zip=await app.inject(url+"?zip=1&refs="+a.ref+","+b.ref);
  assert.equal(zip.statusCode,200);
  assert.equal(zip.rawPayload.toString("ascii",0,2),"PK");
  assert.deepEqual(calls,["lanczos3"]);
  await manifest("scenery");
  const ai=(await post("ai")).json(), classic=(await post("classic")).json();
  assert.equal(ai.media.method,"RealESRGAN_x4plus_anime_6B-x4-lanczos3");
  assert.equal(classic.media.method,"lanczos3");
  assert.equal(ai.media.height,2160);
  assert.notEqual(classic.media.sha256,ai.media.sha256);
  assert.equal(await readFile(source,"utf8"),"original");
});

test("NS-068C restart, damaged/deleted cache, read-only download, source replacement",async t=>{
  const {store,create,calls,source}=await fixture(t);
  const load=()=>create().load(id,file,"ai",signal);
  const a=await load();
  assert((await load()).result.cached);
  const path=join(store.cache,(await readdir(store.cache))[0]);
  await writeFile(path,"bad");
  await assert.rejects(store.load(id,file,"ai",signal,a.result.media.sourceSha256),/Кеш/);
  assert.equal(calls.length,1);
  assert(!(await load()).result.cached);
  await unlink(path);
  assert(!(await load()).result.cached);
  await writeFile(source,"changed");
  await assert.rejects(store.load(id,file,"ai",signal,a.result.media.sourceSha256),/изменился/);
  assert.notEqual((await load()).result.media.sourceSha256,a.result.media.sourceSha256);
  assert.equal(calls.length,4);
});

test("NS-068C invalid PNG, vertical, path and format rejection",async t=>{
  const {dir,manifest,store,post,calls}=await fixture(t);
  await assert.rejects(new DesktopStore(dir).load(id,file,"qhd",signal),/PNG/);
  await manifest("character","wallpaper");
  assert.equal((await post("ai")).statusCode,409);
  await assert.rejects(store.load(id,"../"+file,"ai",signal));
  assert.equal((await post("constructor")).statusCode,409);
  assert.deepEqual(calls,[]);
});

for (const [code,reason] of [[10,/весов/],[11,/GPU/],[12,/видеопамяти/],[15,/Другая/],[1,/Python/]] as const) {
  test("NS-068C worker failure "+code+" never silently switches to Classic",async t=>{
    const methods:string[]=[];
    const {post,store}=await fixture(t,async (_,p)=>{
      methods.push(p.method);
      if (p.weights) throw workerError(code);
      return {data:Buffer.from("explicit classic")};
    });
    const res=await post("ai");
    assert.equal(res.statusCode,409);
    assert.match(res.json().error,reason);
    assert.equal(methods.length,1);
    assert.deepEqual(await readdir(store.cache),[]);
    assert.equal((await post("classic")).statusCode,200);
  });
}

test("NS-068C cancellation before commit then retry",async t=>{
  const ctrl=new AbortController();
  const {store}=await fixture(t,async()=>{
    ctrl.abort();
    return {data:Buffer.from("fixture")};
  });
  await assert.rejects(store.load(id,file,"classic",ctrl.signal),{name:"AbortError"});
  assert.deepEqual(await readdir(store.cache),[]);
  assert(!(await store.load(id,file,"classic",signal)).result.cached);
});

test("NS-068C one active worker and exclusion of generation",async t=>{
  const entered=deferred(), finish=deferred();
  const {post,app}=await fixture(t,async()=>{
    entered.resolve();
    await finish.promise;
    return {data:Buffer.from("ok")};
  });
  app.post("/api/autopilot/start",async()=>({ok:true}));
  const first=post("ai").then(r=>r.statusCode);
  await entered.promise;
  try {
    assert.equal((await post("ai")).statusCode,409);
    assert.equal((await app.inject({url:"/api/autopilot/start",method:"POST"})).statusCode,409);
  } finally { finish.resolve(); }
  assert.equal(await first,200);
});

test("NS-068C ENOSPC on atomic commit cleans temporary output",async t=>{
  const {store,post,source}=await fixture(t);
  const rename=t.mock.method(io,"rename",async()=>{throw errno("ENOSPC")});
  assert.match((await post("classic")).json().error,/места/);
  assert.deepEqual(await readdir(store.cache),[]);
  assert.equal(await readFile(source,"utf8"),"original");
  rename.mock.restore();
  assert.equal((await post("classic")).statusCode,200);
});
