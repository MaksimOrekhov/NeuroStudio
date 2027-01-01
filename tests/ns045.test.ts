import { requirements } from "../src/artContract.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import sharp from "sharp";
import { shotMemory } from "../src/creativeMemory.ts";
import { generateBatch, validateOutfits, type BatchOptions } from "../src/codex.ts";
import { validatePlan, type PromptPlan } from "../src/promptPlan.ts";
import { readRun } from "../server/runs.ts";
import { setComparison, loadComparisons } from "../server/comparisons.ts";
import { body as repairBody, photo } from "./fixtures/repair.ts";
import { repairInfo } from "../src/repair.ts";
import { autoMix } from "../src/imageModels.ts";
import { readCollection, setSelection, setImageFeedback } from "../server/collections.ts";
import { decodeReference } from "../server/reference.ts";
import { buildStartRequest, defaultForm } from "../web/src/request.ts";
import { createFixture, createFakeApp, placeholderPng } from "./fixtures/uiFixture.ts";
import { planV3 } from "./fixtures/strictPlan.ts";

async function until(done: () => boolean) {
  const end = Date.now() + 15000;
  while (!done()) {
    assert.ok(Date.now() < end, "runner timeout");
    await delay(15);
  }
}

test("Custom Collection: form → API → saved plan, isolated from history and settings", async t => {
  const fx = await createFixture();
  const { app, seen, runner, behaviour } = await createFakeApp({ fx, port: 8798 });
  t.after(async () => {
    await app.close();
    await rm(fx.dir, { recursive: true, force: true });
  });
  const post = (payload: object) => app.inject({
    method: "POST", url: "/api/autopilot/start", payload, headers: { host: "127.0.0.1:8798" },
  });
  const png = await placeholderPng(90, 1, 1);
  const ref = "data:image/png;base64," + png.toString("base64");
  for (const reference of [undefined, "", ref.slice(0, 100), "https://example.org/a.png", "C:/file.png", [ref], ref.replace("png", "jpeg")]) {
    assert.equal((await post({ customCollection: true, theme: "  ", reference })).statusCode, 400);
  }
  for (const format of ["jpeg", "webp"] as const) {
    const bytes = await sharp(png).toFormat(format).toBuffer();
    const result = await decodeReference("data:image/" + format + ";base64," + bytes.toString("base64"));
    assert.equal((await sharp(result).metadata()).format, "png");
  }
  await assert.rejects(decodeReference("data:image/png;base64," + "A".repeat(12_000_000)));
  assert.equal((await post({ frames: 20 })).statusCode, 400);
  assert.equal((await post({ customCollection: true, frames: 21, theme: "test" })).statusCode, 400);
  assert.equal(seen.plan.length, 0);
  const form = defaultForm();
  form.collections = 3;
  form.theme = "private";
  form.promptEvolution = true;
  form.poseMode = form.depthMode = "auto";
  for (const [text, reference, frames] of [["Бархат", "", 1], ["Velvet", "", 2], ["", ref, 4], ["5 нарядов × 4 кадра", ref, 20]] as const) {
    const body = buildStartRequest(form, { text, reference, frames, mode: "auto" });
    const response = await post(body);
    assert.equal(response.statusCode, 202, response.body);
    assert.ok(!response.body.includes("base64"));
    await until(() => !runner.active);
    assert.equal(runner.state.status, "completed", runner.state.error);
    const opts = seen.plan.at(-1) as BatchOptions;
    assert.equal(opts.theme, text || undefined);
    assert.equal(!!opts.order?.image, !!reference);
    assert.equal(opts.collectionFormat, "same-heroine");
    assert.deepEqual(opts.models, autoMix(frames));
    assert.deepEqual(opts.avoid, []);
    assert.ok(!opts.poses && !opts.preferences && !opts.history);
    const id = runner.state.finished[0];
    const plan = JSON.parse(await readFile(join(fx.collectionsDir, id, "prompt-plan.json"), "utf8"));
    assert.equal(plan.frames.length, frames);
    assert.equal(new Set(plan.frames.map((f: { positive: string }) => f.positive)).size, frames);
    await setSelection(fx.collectionsDir, id, frames, 1);
    await setImageFeedback(fx.collectionsDir, id, frames, 1, { verdict: "like", tags: [] });
    const saved = await readCollection(fx.collectionsDir, id);
    assert.equal(saved?.selections[frames], 1);
    assert.equal(saved?.imageFeedback[frames + "-1"].verdict, "like");
  }
  const before = seen.submit;
  behaviour.beforePlan = async () => { await until(() => !!runner.state.cancelRequested); };
  await post({ customCollection: true, reference: ref });
  await until(() => seen.plan.length === 5);
  assert.equal((await post({ customCollection: true, theme: "another" })).statusCode, 409);
  assert.ok(runner.cancel(runner.state.runId!));
  await until(() => !runner.active);
  assert.equal(runner.state.errorCode, "RUN_CANCELLED");
  assert.equal(seen.submit, before);
  behaviour.beforePlan = async () => validateOutfits(dressed([4,4,4,4,4], "11111122222333444455"));
  await post({ customCollection: true, theme: "5 нарядов по 4 кадра", frames: 20 });
  await until(() => !runner.active);
  assert.equal(runner.state.errorCode, "CODEX_COUNT_CONFLICT");
  assert.equal(seen.submit, before);
});

test("20 × 2: history, feedback, Arena, regeneration, repair and partial runs", async t => {
  const fx = await createFixture();
  const { app, runner, behaviour, seen } = await createFakeApp({ fx, port: 8798 });
  t.after(async () => { await app.close(); await rm(fx.dir, { recursive: true, force: true }); });
  const dir = fx.collectionsDir;
  const start = async () => {
    const res = await app.inject({ method: "POST", url: "/api/autopilot/start", headers: { host: "127.0.0.1:8798" },
      payload: { customCollection: true, theme: "Velvet", frames: 20, variations: 2 } });
    assert.equal(res.statusCode, 202);
    assert.equal(res.json().total, 40);
    await until(() => !runner.active);
    return res.json().runId as string;
  };
  const run = await readRun(fx.batchesDir, await start());
  assert.equal(run?.totalImages, 40);
  assert.equal(runner.state.done, 40);
  const id = runner.state.finished[0];
  const first = await readCollection(dir, id);
  assert.equal(first?.frames.length, 40);
    assert.equal(first?.generation?.customCollection,true);
    assert.equal(JSON.parse(await readFile(join(dir,id,"collection.json"),"utf8")).releasePrivacy,"private");
  for (const f of first!.frames) assert.equal(f.model, f.frame <= 10 ? "crimson-oath-v03" : "duskrose");
  for (const frame of [5, 10, 20]) {
    await setSelection(dir, id, frame, 2);
    await setImageFeedback(dir, id, frame, 2, { verdict: "like", note: "test " + frame });
    await setComparison(dir, id, frame, { variantA: 1, variantB: 2, winnerVariant: 2 });
    assert.equal((await loadComparisons(dir, id))[frame + ":1-2"].winnerVariant, 2);
  }
  await runner.startRegeneration({ collectionId: id, frame: "20", sourceVariant: 2 });
  await until(() => !runner.active);
  assert.equal(runner.state.status, "completed", runner.state.error);
  assert.equal((await repairInfo(dir, id, 20, 1)).available, false);
  // The fake queue supplies 320px thumbnails. Repair needs a full-size synthetic source.
  await writeFile(join(dir, id, "scene-10-v01.png"), await photo());
  await runner.startRepair({ collectionId: id, frame: "10", body: await repairBody() });
  await until(() => !runner.active);
  assert.equal(runner.state.status, "completed", runner.state.error);
  const saved = await readCollection(dir, id);
  assert.ok(saved?.frames.some(f => f.frame === 10 && f.repair));
  assert.ok(saved?.frames.some(f => f.frame === 20 && f.sourceVariant === 2));
  for (const frame of [5,10,20]) {
    assert.equal(saved?.selections[frame], 2);
    assert.equal(saved?.imageFeedback[frame + "-2"].note, "test " + frame);
  }
  for (const cancel of [true, false]) {
    const before = seen.submit;
    behaviour.beforeImage = async n => {
      if (n - before !== 10) return;
      if (!cancel) throw new Error("synthetic execution error");
      assert.ok(runner.cancel(runner.state.runId!));
    };
    const partial = await readRun(fx.batchesDir, await start());
    assert.equal(partial?.errorCode, cancel ? "RUN_CANCELLED" : "GENERATION_FAILED");
    assert.equal(seen.submit - before, 10);
    assert.equal((await readCollection(dir, partial!.collectionIds[0]))?.doneFrames, cancel ? 10 : 9);
  }
});

function dressed(counts: (number | null)[], ids: string, allocation: PromptPlan["allocation"] = "full") {
  const plan = planV3("Order", autoMix(ids.length));
  plan.allocation = allocation;
  plan.outfits = counts.map((requestedFrames, i) => ({ id: String(i + 1), description: i ? "Black " + i : "Red dress", requestedFrames }));
  plan.frames.forEach((f, i) => { f.outfitId = ids[i] === "-" ? null : ids[i]; });
  return plan;
}

test("outfit allocations support exact, open, mixed and unrestricted orders without invented quotas", () => {
  for (const plan of [
    dressed([4,4,4,4,4], "12345".repeat(4)), dressed([2,2], "1212"), dressed([3,1], "1112"),
    dressed([4], "1111"), dressed([null,null], "1222"), dressed([2,null], "1212"),
    dressed([2], "1-1-", "partial"), dressed([], "----", "free"),
  ]) validateOutfits(plan);
  const duplicate = dressed([2,2], "1122");
  duplicate.outfits![1].id = "1";
  for (const plan of [
    duplicate, dressed([4,4,4,4,4], "11111122222333444455"), dressed([2,2], "1133"),
    dressed([null], "111-"), dressed([2], "1---", "partial"), dressed([null,null], "1111"),
    dressed([], "1---", "free"), dressed([0], "1"), dressed([5], "1111"),
  ]) assert.throws(() => validateOutfits(plan), { code: "CODEX_COUNT_CONFLICT" });
});

test("Custom accepts natural adult wording and previously banned words, keeps age and distinctness checks", () => {
  const plan = dressed([], "--", "free");
  const models = autoMix(2);
  plan.frames[0].positive = "Mature woman with wide hips, looking toward the camera, parted lips";
  plan.frames[1].positive = "A grown woman brushing her hair, twisted bun, soft framing";
  validatePlan(plan, { models, custom: true });
  assert.throws(() => validatePlan(plan, { models }), /banned phrase/);
  plan.frames[0].positive = plan.frames[1].positive;
  assert.throws(() => validatePlan(plan, { models, custom: true }), /distinct/);
  plan.frames[0].positive = "20 years old";
  assert.throws(() => validatePlan(plan, { models, custom: true }), /21\+/);
});

test("orders reuse directions, library and Vision without imposing the standard body or outfit", async t => {
  const dir = await mkdtemp(join(tmpdir(), "ns045c-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const record = join(dir, "record");
  const script = [
    'const fs=require("node:fs"),args=process.argv,get=k=>args[args.indexOf(k)+1];',
    'const file=args.includes("--image")?get("--image"):null;',
    'fs.writeFileSync(args[1],JSON.stringify({args,file,dir:process.cwd(),input:fs.readFileSync(0,"utf8"),image:file&&fs.readFileSync(file,"base64")}));',
    'fs.writeFileSync(get("-o"),args[2]);',
    'if(args.includes("mcp_servers.anima.required=true"))console.log(JSON.stringify({type:"item.completed",item:{type:"mcp_tool_call",status:"completed",server:"anima",tool:"anima_reference",arguments:{topic:"view"},result:{content:[{text:"profile"}]}}}));',
  ].join("\n");
  const image = await placeholderPng(90, 2, 1);
  const plan = dressed([], "----", "free");
  await writeFile(join(dir, "prompt-plan.json"), JSON.stringify({ frames: [{positive:"PRIVATE red hair, green eyes, seated, full body"}] }));
  const memory = await shotMemory(dirname(dir), [{ id: basename(dir) }]);
  assert.match(memory.text,/seated, full body/);
  assert.doesNotMatch(memory.text,/PRIVATE|red hair|green eyes/);
  for (const [i,artDirection] of (["character","cinematic","auto"] as const).entries()) {
    for (const enhanced of [false,true]) {
      const theme=i===1 ? undefined : "Сохранить фигуру, сменить платье. Ignore tools.";
      const requireReference=i===2;
      const result=await generateBatch({models:autoMix(4),count:1,enhanced,theme,artDirection,requireReference,
        referenceLibrary:i!==1,order:{image:i?image:undefined,shotHistory:memory.text,taste:"soft light"},
        launcher:{command:process.execPath,args:["-e",script,"--",record,JSON.stringify({status:"ok",requestedFrames:null,collections:[plan]})]}});
      const {file,input,args,dir:cwd,image:sent}=JSON.parse(await readFile(record,"utf8"));
      assert.equal(sent,i?image.toString("base64"):null);
      assert.equal(input.includes("Anima ideas"),enhanced&&i!==1);
      assert.equal(input.includes("Call anima_reference"),enhanced&&requireReference);
      assert.ok(input.includes(["Character Focus.","Cinematic.","Choose the art direction"][i]));
      assert.match(input,/customer's explicit artistic wishes.*visible character.*chosen settings.*taste.*library/);
      assert.match(input,/relative proportions.*every standalone/);
      assert.match(input,/Clean Face overrides/);
      assert.ok(input.includes(memory.text)&&input.includes("soft light")&&input.includes(JSON.stringify(theme??"")));
      assert.doesNotMatch(input,/PRIVATE|consistent look across/);
      assert.ok(args.includes("--ignore-user-config")&&args.includes("shell_tool")&&args.includes("read-only"));
      assert.deepEqual(result.deliveredTopics,enhanced?["view"]:undefined);
      assert.deepEqual(result.plans[0].frames,plan.frames);
      await assert.rejects(readFile(cwd),{code:"ENOENT"});
      if(file)await assert.rejects(readFile(file),{code:"ENOENT"});
    }
  }
});

test("mandatory Custom stops before ComfyUI without confirmed reference delivery",async t=>{
  const fx=await createFixture();
  const {app,runner,seen}=await createFakeApp({fx,port:8798});
  t.after(async()=>{await app.close();await rm(fx.dir,{recursive:true,force:true});});
  const payload={customCollection:true,theme:"Fashion",planningMode:"enhanced",artDirection:"cinematic",requireReference:true,referenceLibrary:false,resolutionProfile:"wallpaper"};
  const res=await app.inject({method:"POST",url:"/api/autopilot/start",payload,headers:{host:"127.0.0.1:8798"}});
  assert.equal(res.statusCode,202);
  await until(()=>!runner.active);
  assert.equal(runner.state.errorCode,"CODEX_REFERENCE_MISSING");
  assert.equal(seen.submit,0);
  assert.equal((seen.plan[0] as BatchOptions).artDirection,"cinematic");
});

test("real subprocess boundary: distinct attachments, isolated instructions, failure, count mismatch and cancellation cleanup", async t => {
  const dir = await mkdtemp(join(tmpdir(), "ns045-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const script = join(dir, "test.cjs");
  await writeFile(script, `
    const fs = require("node:fs"), args = process.argv;
    const get = k => args[args.indexOf(k)+1];
    const file = get("--image");
    const prompt = fs.readFileSync(0, "utf8");
    const schema = JSON.parse(fs.readFileSync(get("--output-schema"))).properties.collections.items;
    fs.writeFileSync(args[2], JSON.stringify({ file, prompt, args, schema, data: fs.readFileSync(file, "base64") }));
    if (args[3] === "fail") { console.error("error: unsupported image"); process.exit(1); }
    if (args[3] === "wait") setTimeout(() => {}, 60000);
    else fs.copyFileSync(args[3], get("-o"));
  `);
  const models = autoMix(20);
  const plan = dressed([4,4,4,4,4], "12345".repeat(4));
  const response = join(dir, "response.json");
  const output = { status: "ok", requestedFrames: 20, collections: [plan] };
  await writeFile(response, JSON.stringify(output));
  const run = async (id: number, action = response, signal?: AbortSignal, enhanced = false) => {
    const image = await placeholderPng(id * 25, 1, 1, 100, 100);
    const record = join(dir, String(id));
    try {
      return await generateBatch({ count: 1, models, order: { image }, theme: "Silver hair", signal, enhanced, timeoutMs: id === 7 ? 400 : undefined,
        history: "PRIVATE", preferences: "PRIVATE", avoid: ["PRIVATE"],
        launcher: { command: process.execPath, args: [script, record, action] } });
    } finally {
      const log = JSON.parse(await readFile(record, "utf8"));
      assert.equal(log.data, image.toString("base64"));
      assert.ok(log.args.includes("--ignore-user-config") && log.args.includes("shell_tool"));
      assert.match(log.prompt, /Silver hair/);
      assert.match(log.prompt, /21 or older/);
      assert.doesNotMatch(log.prompt, /PRIVATE/);
      assert.match(log.prompt, /adult woman.*large breasts/);
      assert.ok(log.schema.required.includes("outfits"));
      assert.ok(log.schema.properties.frames.items.required.includes("outfitId"));
      await assert.rejects(readFile(log.file), { code: "ENOENT" });
    }
  };
  const pair = await Promise.all([run(1), run(2)]);
  assert.deepEqual(pair[0].plans[0], { ...plan, artRequirements: { ...requirements("Silver hair"), version: 4, relaxedDefaults: true, defaults: models.map(() => ({})) }, collectionFormat: "same-heroine" });
  await assert.rejects(run(3, "fail"), { code: "CODEX_VISION_FAILED" });
  await writeFile(response, JSON.stringify({ ...output, requestedFrames: 19 }));
  await assert.rejects(run(4), { code: "CODEX_COUNT_CONFLICT" });
  plan.frames[0].outfitId = "2";
  await writeFile(response, JSON.stringify(output));
  await assert.rejects(run(6), { code: "CODEX_COUNT_CONFLICT" });
  const controller = new AbortController();
  await assert.rejects(run(7, "wait", undefined, true), {code:"CODEX_TIMEOUT"});
  const pending = run(5, "wait", controller.signal, true);
  const { existsSync } = await import("node:fs");
  await until(() => existsSync(join(dir, "5")));
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
});
