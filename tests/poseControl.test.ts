import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { AutopilotRunner } from "../server/runner.ts";
import { buildApp } from "../server/app.ts";
import { planV3 } from "./fixtures/strictPlan.ts";
import { H, reliabilityEnv, until } from "./fixtures/reliability.ts";
import { ComfyClient, MODELS, applyParams, loadWorkflow, type Graph } from "../src/comfy.ts";
import { choose, crop, assign, toggleLock, type Draft } from "../web/src/poses/core.ts";
import { migrateOrigins, seriesMode, candidates, checkControl, algorithm, selectSeries, model, type Control } from "../web/src/poses/control.ts";
import { framing, catalog, adapters, prepareMaps, mapFile, digest } from "../src/poseControl.ts";
import { generateBatch } from "../src/codex.ts";
import { compileScenes } from "../src/sceneRules.ts";
import { direction, conflict, stagedComposition } from "../src/poseDirection.ts";
import { attach, node } from "../src/poseWorkflow.ts";

const pack = catalog();
const manual = (): Control => ({
  mode: "manual", profile: "portrait", method: "rgb", rows: [8, 11].map((n, i) => ({
    id: "scene-" + i, locked: true, choice: choose(pack, pack.poses[n], "portrait")
  }))
});
const models = [model, model];
test("Strict v4 gates, synthetic 0/1/12/100, deterministic variety, locks and explicit repeats", () => {
  const s: Control = { ...manual(), mode: "auto", algorithm, seed: 17, rows: models.map((_, i) => ({ id: "s" + i, locked: false })) };
  assert.equal(candidates(pack, s).length, 0);
  assert.deepEqual(candidates(pack, { ...s, profile: "landscape" }).map(p => p.id), ["side-recline"]);
  for (const n of [0, 1, 12, 100]) {
    const synthetic = {
      ...pack, poses: Array.from({ length: n }, (_, i) => ({
        ...pack.poses[8], id: "p" + i, art: "accepted",
        views: pack.poses[8].views.map(v => ({ ...v, art: "accepted", geometry: "Ready", anima: true }))
      }))
    };
    if (n < 2) assert.throws(() => selectSeries(synthetic, s, models), /Недостаточно/);
    if (!n) continue;
    const run = () => selectSeries(synthetic, { ...s, repeats: true }, models);
    const rows = run();
    assert.deepEqual(rows, run());
    assert.equal(new Set(rows.map(r => r.choice!.pose)).size, Math.min(n, 2));
    if(n>=12){
      const avoid=rows[0].choice!.pose;
      const recent=[{pose:avoid,family:"motion",rating:1}];
      assert.notEqual(selectSeries(synthetic,s,models,"",recent)[0].choice!.pose,avoid);
      const disabled=structuredClone(synthetic);
      disabled.poses.find(p=>p.id===avoid)!.art="disabled";
      assert.throws(()=>checkControl(disabled,{...s,rows},models),/Кадр 1/);
      assert.throws(()=>selectSeries(synthetic,s,models,"",[],[{pose:"kneeling"}]),/Недостаточно/);
    }
    assign({scenes:rows,count:2,generation:0},rows[0].id,{...rows[0].choice!,x:.05,mirror:true});
    const mixed: Control = { ...s, mode: "mixed", repeats: true, rows };
    assert.deepEqual(selectSeries(synthetic, mixed, models)[0], rows[0]);
    rows[1].locked = true;
    assert.deepEqual(selectSeries(synthetic, mixed, models), rows);
    assert.throws(() => selectSeries(synthetic, mixed, [model, "duskrose"]), /Кадр 2/);
    assert.throws(() => selectSeries(synthetic, { ...mixed, profile: "landscape" }, models), /Ориентация/);
    const start = performance.now();
    for (let i = 0; i < 100; i++)run();
    console.log("Auto", n, "IDs, 100 selections ms", performance.now() - start);
  }
});
test("Origins survive locks, legacy migration never uses explanations, unfinished Mixed is blocked",()=>{
  const s=manual(), draft:Draft={scenes:s.rows,generation:0,count:2};
  s.rows[0].reason="irrelevant";
  migrateOrigins(s.rows);
  assert.equal(seriesMode(s.rows),"manual");
  assert.equal(s.rows[0].origin,"manual");
  toggleLock(draft,s.rows[0].id);
  assert.equal(seriesMode(s.rows),"mixed");
  assert.throws(()=>checkControl(pack,{...s,mode:"mixed"},models),/Свободный/);
  assert.throws(()=>checkControl(pack,s,models),/Режим/);
  s.rows[0].origin="auto";s.rows[0].selectionSeed=4;
  delete s.rows[0].reason;
  toggleLock(draft,s.rows[0].id);
  assert.equal(s.rows[0].origin,"auto");
  assert.throws(()=>checkControl(pack,{...s,algorithm,seed:4},models),/допуска/);
  assign(draft,s.rows[0].id,s.rows[0].choice);
  assert.equal(s.rows[0].origin,"manual");
  assert.equal(s.rows[0].selectionSeed,undefined);
  checkControl(pack,s,models);
  const old=manual().rows;old[1].locked=false;
  migrateOrigins(old,17);
  assert.equal(old[1].origin,"auto");
  assert.equal(old[1].selectionSeed,17);
});
test("Projection snapshot covers translations, portrait and mirror",async()=>{
  const s=manual(), c=s.rows[0].choice!, portrait=s.rows[1].choice!;
  c.y=.48;
  crop(pack.poses[11].views[0],portrait,3);
  const maps=await prepareMaps(s);
  assert.equal(maps[0].snapshot.framing,"waist_up");
  assert.equal(maps[1].snapshot.framing,"chest_up");
  c.y=0;c.x=.4;
  assert.equal(framing(c),undefined);
  c.mirror=true;c.x=-.4;
  assert.equal((await prepareMaps(s))[0].snapshot.framing,"partial");
  assert.equal(maps[0].snapshot.scene.choice.y,.48);
});
test("Manual validates revision, view, model, map integrity, crop and mirror before submission", async () => {
  const s = manual(), c = s.rows[1].choice!;
  c.revision++;
  assert.throws(() => checkControl(pack, s, models), /Кадр 2/); c.revision--;
  c.view = "absent"; assert.throws(() => checkControl(pack, s, models), /ракурс/); c.view = "main";
  c.mirror = true; crop(pack.poses[11].views[0], c, 2.1);
  checkControl(pack, s, models);
  assert.throws(() => checkControl(pack, s, [model, "duskrose"]), /Кадр 2/);
  assert.throws(() => conflict("lying", "kneeling", 1, false), /Кадр 2/);
  assert.match(direction(s).text, /waist_up|head_to_mid_thigh/);
  await assert.rejects(prepareMaps(s, undefined, async () => Buffer.from("bad")), /SHA-256/);
  const a = await prepareMaps(s);
  s.rows[0].choice!.x = .05;
  const b = await prepareMaps(s);
  assert.notEqual(a[0].snapshot.sha, b[0].snapshot.sha);
  assert.equal(a[1].snapshot.sha, b[1].snapshot.sha);
  assert.equal(a[1].snapshot.scene.choice.mirror, true);
  const wide:Control={...manual(),profile:"landscape"};
  wide.rows=wide.rows.slice(0,1);
  wide.rows[0].choice!.profile="landscape";
  checkControl(pack,wide,[model]);
  const [canvas]=await prepareMaps(wide);
  assert.deepEqual(canvas.snapshot.source,[768,1152]);
  assert.deepEqual(canvas.snapshot.size,[1152,768]);
});
test("Shared planning session keeps intent, crop, sides and format using only fixture responses", async () => {
  const s = manual();
  s.rows[0].choice = choose(pack, pack.poses[9], "portrait");
  s.rows[0].choice.mirror = true;
  crop(pack.poses[11].views[0], s.rows[1].choice!, 3);
  const staging = direction(s);
  assert.match(staging.text, /right palm on bench/i);
  assert.doesNotMatch(staging.text, /Bent left knee/);
  const composition = stagedComposition(s);
  assert.equal(composition.scenes![1].framing, "chest_up");
  assert.throws(() => stagedComposition(s, undefined, [{}, { framing: "full_body" }]), /Кадр 2/);
  for (const collectionFormat of ["free", "same-heroine", "thematic", "transformation"] as const) {
    const scenes = compileScenes("", { composition, count: 2, collectionFormat });
    const p = planV3("Indigo", models);
    p.frames.forEach((f, i) => {
      f.sceneId = staging.ids[i];
      if (i && collectionFormat === "thematic") {
        f.heroine = f.heroine!.replace("chestnut bob", "silver braids");
        f.intent!.cast = ["silver braids"];
        f.positive = f.positive.replace("chestnut bob", "silver braids");
      }
      if (i && collectionFormat !== "same-heroine") {
        f.heroine = f.heroine!.replace("mustard knit top", "blue velvet gown");
        f.positive = f.positive.replace("mustard knit top", "blue velvet gown");
      }
      f.positive = f.positive.replace(i ? "rear three-quarter view, head-to-mid-thigh composition" : "front view, head to upper hips",
        i ? "chest up, right hand near collarbone" : "full body, seated sideways on a low bench");
    });
    let calls = 0;
    const script = `const fs=require("node:fs");
      const schema=JSON.parse(fs.readFileSync(process.argv[process.argv.indexOf("--output-schema")+1]));
      if(!schema.properties.collections.items.properties.frames.items.required.includes("sceneId"))process.exit(4);
      fs.readFileSync(0);
      fs.writeFileSync(process.argv[process.argv.indexOf("-o")+1],process.argv[1]);`;
    const result = await generateBatch({
      count: 1, models, composition, scenes, staging, collectionFormat, director: "freedom",
      onContext: async ({ prompt }) => { assert.ok(prompt.includes(staging.text)); calls++; },
      launcher: { command: process.execPath, args: ["-e", script, "--", JSON.stringify({ collections: [p] })] }
    });
    assert.equal(calls, 1);
    assert.deepEqual(result.plans[0].frames.map(f => f.sceneId), staging.ids);
  }
});
const archive = "local/033B/review/reveal/graphs";
test("NS-033 replay of all eight local executed graphs", { skip: !existsSync(archive) }, async () => {
  const base = await loadWorkflow("workflows/anima-crimson-oath.api.json");
  const [{ snapshot }] = await prepareMaps(manual());
  for (const n of [1, 2, 3, 4]) for (const letter of ["A", "B"]) {
    const g = JSON.parse(await readFile(join(archive, n + letter + "-executed.json"), "utf8"));
    const method = letter === "A" ? "rgb" : "outline";
    const { width, height } = g["90:74"].inputs;
    const free = applyParams(base, {
      positive: g["90:77"].inputs.text, negative: g["90:75"].inputs.text,
      seed: g["90:76"].inputs.seed, filenamePrefix: "pair", unet: MODELS[model]
    });
    const result = attach(free, {
      ...snapshot, method, adapter: adapters[method], image: g.map.inputs.image,
      profile: width > height ? "landscape" : "portrait", size: [width, height]
    });
    assert.deepEqual(result, g);
    assert.ok(!free.apply && free["91"]);
  }
});
test("Offline ComfyUI HTTP: full API, all maps before first submit, cancel, restart and repeat", async t => {
  const e = await reliabilityEnv(t);
  const maps = new Map<string, Buffer>(), sent: Graph[] = [];
  let missing = false, damage = false, badOrder = false, plans = 0;
  const server = createServer(async (req, res) => {
    const u = new URL(req.url!, "http://localhost");
    const parts: Buffer[] = []; for await (const chunk of req) parts.push(chunk);
    const body = Buffer.concat(parts);
    const reply = (value: unknown) => res.end(JSON.stringify(value));
    if (u.pathname === "/system_stats") return reply({ system: {}, devices: [] });
    if (u.pathname === "/object_info") {
      const info = Object.fromEntries([...Object.values(e.graph).map(v => v.class_type), "LoadImage", node].map(c => [c, { input: { required: {} } }]));
      info.UNETLoader.input.required = { unet_name: [[MODELS[model]]] };
      info[node].input.required = { lllite_name: [missing ? [] : Object.values(adapters)] };
      return reply(info);
    }
    if (u.pathname === "/upload/image") {
      const data = await new Response(new Uint8Array(body), { headers: { "content-type": req.headers["content-type"]! } }).formData();
      const f = data.get("image") as File;
      maps.set(f.name, Buffer.from(await f.arrayBuffer()));
      return reply({ name: f.name, type: "input" });
    }
    if (u.pathname === "/view") {
      const buf = maps.get(u.searchParams.get("filename")!)!;
      return res.end(damage && maps.size === 2 ? buf.subarray(0, 20) : buf);
    }
    if (u.pathname === "/prompt") { sent.push(JSON.parse(body.toString()).prompt); return reply({ prompt_id: String(sent.length) }); }
    if (u.pathname.startsWith("/history/")) return reply({
      [sent.length]: {
        status: { completed: true }, outputs: {
          46: {
            images: [
              { filename: sent.at(-1)!.map.inputs.image, type: "output", subfolder: "" }]
          }
        }
      }
    });
    res.writeHead(404); res.end();
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); });
  const address = server.address(); assert.ok(address && typeof address === "object");
  const client = new ComfyClient("http://127.0.0.1:" + address.port);
  const make = () => new AutopilotRunner({
    ...e, client, baseGraph: e.graph, plan: async opts => {
      plans++;
      const p = planV3("Ruby", opts.models);
      assert.ok(opts.staging?.text.includes("Fixed staging"));
      p.frames.forEach((f, i) => f.sceneId = opts.staging!.ids[badOrder ? 1 - i : i]);
      if(opts.staging!.ids[1]==="scene-0") p.frames[1].positive+=", waist up";
      return { plans: [p], ms: 1, tokens: null, raw: "{}" };
    }
  });
  const runner = make();
  const app = buildApp({ ...e, runner, comfyUrl: "http://unused", port: 8787, statusClient: client });
  t.after(() => app.close());
  const s = manual(); s.rows[0].choice!.y=.48; s.rows.reverse(); s.method = "outline";
  const send = () => app.inject({
    method: "POST", url: "/api/autopilot/start", headers: H, payload: {
      frames: 2, variations: 2, collections: 1,
      imageModels: { mode: "only", model }, poseControl: s
    }
  });
  const settle = () => until(() => !runner.active);
  delete process.env.NEUROSTUDIO_POSE_CONTROL;
  assert.equal((await send()).statusCode, 400);
  process.env.NEUROSTUDIO_POSE_CONTROL = "1";
  t.after(() => { delete process.env.NEUROSTUDIO_POSE_CONTROL; });
  missing = true;
  const start = await send(); assert.equal(start.statusCode, 202, start.body);
  await settle(); assert.match(runner.state.error!, /7000/); assert.equal(plans, 0);
  missing = false; badOrder = true; await send(); await settle(); assert.match(runner.state.error!, /порядок/);
  badOrder = false; damage = true; await send(); await settle(); assert.match(runner.state.error!, /Кадр 2/);
  damage = false; await send(); runner.cancel(runner.state.runId!); await settle();
  assert.equal(sent.length, 0);
  maps.clear(); await send(); s.rows.reverse(); await settle();
  assert.equal(runner.state.status, "completed", runner.state.error);
  const history = () => app.inject({ method: "GET", url: "/api/poses/history", headers: H });
  assert.equal((await history()).json().length, 4);
  assert.equal(sent.length, 4); assert.equal(maps.size, 2);
  assert.notEqual(sent[0].map.inputs.image, sent[2].map.inputs.image);
  const id = runner.state.collectionId!, dir = join(e.collectionsDir, id);
  const saved = JSON.parse(await readFile(join(dir, "scene-01-v02.json"), "utf8"));
  assert.equal(saved.poseControl.scene.id, "scene-1");
  assert.deepEqual(saved.graph, sent[1]);
  const x=saved.poseControl.scene.choice;
  const examples=(revision:number)=>app.inject({method:"GET",headers:H,
    url:"/api/quality/examples?"+new URLSearchParams({pose:x.pose,view:x.view,pack:x.pack,revision:String(revision)})});
  const oldFlag=process.env.NEUROSTUDIO_QUALITY;
  try {
    delete process.env.NEUROSTUDIO_QUALITY;
    assert.equal((await examples(x.revision)).statusCode,404);
    process.env.NEUROSTUDIO_QUALITY="1";
    assert.equal((await examples(x.revision)).json().length,2);
    assert.deepEqual((await examples(999)).json(),[]);
    assert.equal(sent.length,4);
  } finally {
    if(oldFlag===undefined)delete process.env.NEUROSTUDIO_QUALITY;
    else process.env.NEUROSTUDIO_QUALITY=oldFlag;
  }
  const count = plans; maps.clear();
  const restart = make(), req = { collectionId: id, frame: 1, sourceVariant: 2 };
  await restart.startRegeneration(req); await until(() => !restart.active);
  assert.equal(restart.state.status, "completed", restart.state.error);
  assert.equal(sent.length, 5); assert.equal(plans, count);
  assert.equal(digest([...maps.values()][0]), saved.poseControl.sha);
  assert.notEqual(sent[4]["90:76"].inputs.seed, saved.seed);
  const manifest = join(dir, "collection.json");
  const m = JSON.parse(await readFile(manifest, "utf8"));
  const waist={collectionId:id,frame:2,sourceVariant:1};
  const source=m.frames.find((f:{frame:number;variant:number})=>f.frame===2 && f.variant===1);
  assert.equal(source.poseControl.framing,"waist_up");
  const sidePath=join(dir,source.png.replace(".png",".json"));
  const side=JSON.parse(await readFile(sidePath,"utf8"));
  const poses=pack.poses;
  try {
    pack.poses=[];
    await restart.startRegeneration(waist);await until(()=>!restart.active);
    assert.equal(restart.state.status,"completed",restart.state.error);
    const old=JSON.parse(await readFile(manifest,"utf8"));
    delete old.frames.find((f:{png:string})=>f.png===source.png).poseControl.framing;
    delete side.poseControl.framing;
    await writeFile(sidePath,JSON.stringify(side));
    await writeFile(manifest,JSON.stringify(old));
    await restart.startRegeneration(waist);await until(()=>!restart.active);
    assert.equal(restart.state.status,"completed",restart.state.error);
  } finally { pack.poses=poses; }
  await writeFile(manifest, JSON.stringify({ ...m, releasePrivacy: "private" }));
  assert.deepEqual((await history()).json(), []);
  await writeFile(join(dir, mapFile(saved.poseControl.sha)), "broken");
  await assert.rejects(restart.startRegeneration(req), /SHA-256/);
  maps.clear();
  Object.assign(s, {
    profile: "landscape", mode: "auto", algorithm, seed: 42, repeats: true, method: "rgb",
    rows: [0, 1].map(i => ({ id: "land-" + i, origin:"auto", selectionSeed:42, locked: false, choice: choose(pack, pack.poses[3], "landscape") }))
  });
  await send(); await settle();
  assert.equal(runner.state.status, "completed", runner.state.error);
  assert.equal(sent.at(-1)!["90:74"].inputs.width, 1152);
  assert.equal(sent.at(-1)!.apply.inputs.lllite_name, adapters.rgb);
  server.close(); server.closeAllConnections();
  assert.equal((await send()).statusCode, 503);
});
