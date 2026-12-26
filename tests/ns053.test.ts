import { ANIMA_NEGATIVE } from "../src/negativePrompt.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { requirements, violations, readContract } from "../src/artContract.ts";
import { artisticInstructions, generateBatch, planPrompt, planSchema } from "../src/codex.ts";
import { COLLECTION_FORMATS } from "../src/collectionFormat.ts";
import { buildJobs, checkArtwork } from "../src/collection.ts";
import { graphImageSize, withResolution } from "../src/comfy.ts";
import { validatePlan } from "../src/promptPlan.ts";
import { planV3 } from "./fixtures/strictPlan.ts";
import { reliabilityEnv, H } from "./fixtures/reliability.ts";

const single = "adult woman, 27 years old, large breasts, natural proportions, long hair, blue silk dress, head to upper hips, arms relaxed, direct eye contact";
const casino = "Две эффектные взрослые девушки вместе за покерным столом в роскошном казино. Длинноволосая блондинка в красном вечернем платье и коротковолосая брюнетка в чёрном. Хитрые улыбки, игральные карты.";
const dual = "Two adult women together at a casino poker table. Left, an adult woman, 29 years old, large breasts, natural proportions, long blonde hair in a red evening gown. Right, an adult woman, 30 years old, short brunette bob in a black dress. They exchange sly smiles over playing cards. Head to upper hips, direct eye contact, arms relaxed.";
const errors = (text: string, brief = "") => violations(text, requirements(brief));
const models = ["duskrose"];

test("shared positive rules and audit excerpts reject the old defects, no length quota", async () => {
  const source = await readFile("prompts/CREATIVE_FREEDOM.md", "utf8");
  // A server started before the upgrade reads this file again on every Enhanced request.
  assert.equal(source.split(/^## Output contract\s*$/m).length, 2);
  const { positiveDescription } = readContract(source);
  assert.throws(() => readContract(source.replace("large breasts", "other")), /validator/);
  for (const director of ["classic", "freedom"] as const) {
    const schema = await planSchema(models, undefined, undefined, director) as any;
    assert.equal(schema.properties.frames.items.properties.positive.description, positiveDescription);
  }
  for (const text of [single.replace("large breasts", ""), single + ", huge breast", single.replace("adult woman", "adult"),
    single.replace("27", "20"), single.replace("27 years old", "mature"), single.replace("breast", "breasts"),
    ...["NeuroDreams illustration", "NeuroStudio", "brushing", "camera", "Creative Memory", "poseId", "facial tattoo"].map(x => single + ", " + x)])
    assert.ok(errors(text).length, text);
  assert.deepEqual(errors(single + ", silk".repeat(300)), []);
});

test("audit anatomy variants, scoped explicit exceptions and accessories", () => {
  for (const feature of ["elegant long neck", "a long, elegant neck", "her neck long and relaxed", "swan-like neck",
    "elongated neck", "short neck", "unnaturally narrow waist", "exaggerated proportions", "no long neck"]) {
    assert.ok(errors(single + ", " + feature).length, feature);
  }
  for (const item of ["long necklace", "long hair around her neck", "long neckline", "long neck scarf", "V-neck dress",
    "long neck of a guitar", "stethoscope around her neck", "long necktie", "square neck", "naturally balanced proportions"])
    assert.deepEqual(errors(single + ", " + item), [], item);
  assert.deepEqual(errors(single + ", elegant long neck", "У неё длинная шея"), []);
  assert.ok(errors(single + ", long neck", "без длинной шеи").length);
  assert.ok(errors(single + ", short neck", "long neck").length);
});

test("casino together vs alternating, continuity, transformation and format conflicts", async () => {
  assert.deepEqual(errors(dual, casino), []);
  for (const bad of [single, dual + ", solo", dual.replace("black", "white"), dual.replace("black", "red").replace("red", "black"), dual.replace("brunette", "blonde"),
    dual.replace("playing cards", "dice"), dual.replace("30 years old", "20 years old")]) assert.ok(errors(bad, casino).length);
  for (const format of COLLECTION_FORMATS) for (const enhanced of [false, true]) {
    const prompt = planPrompt(await artisticInstructions("freedom", enhanced), casino, [], 1, undefined, models, true,
      "solo female", "elegant long neck", "", "freedom", format);
    assert.match(prompt, /two adult women together/);
    assert.doesNotMatch(prompt, /Keep one recognizable heroine|Give each frame its own face|solo female|elegant long neck/);
  }
  const different = "Две героини по очереди в разных кадрах";
  const alternate = planV3("Alternating", [...models, ...models]);
  const opts = { models: [...models, ...models], brief: different + ". Блондинка в красном и брюнетка в чёрном." };
  assert.throws(() => validatePlan(alternate, opts), /separate shots/);
  alternate.frames[0].positive = single + ", blonde in red";
  alternate.frames[1].positive = single + ", brunette in black";
  alternate.frames.forEach((f,i) => { f.intent!.cast = [i ? "brunette" : "blonde"]; f.intent!.alternating = true; });
  assert.doesNotThrow(() => validatePlan(alternate, opts));
  assert.ok(errors(dual, different).length);
  assert.deepEqual(errors(single, different), []);
  assert.throws(() => planPrompt("", different, [], 1, undefined, [...models,...models], true, "", "", "", "freedom", "same-heroine"), /формат/);
  for (const theme of ["Одна и та же героиня", "Последовательная трансформация одной героини"])
    assert.match(planPrompt("", theme), /Keep one recognizable heroine throughout/);
});

test("R5 advice cannot displace the end of a long brief, strict profile, no smile, throne or full shot", () => {
  const brief = "Свет и шёлк. ".repeat(600) + "Одна героиня на троне, строгий профиль, без улыбки, в полный рост";
  const advice = "Try direct eye contact with a subtle, playful smile.\nTry chest-up or waist-up framing for intimate portraits.\nWarm highlights.";
  const p = planPrompt("", brief, [], 1, undefined, models, true, advice);
  assert.ok(p.includes(brief) && p.includes("Warm highlights"));
  assert.doesNotMatch(p, /playful smile|chest-up/);
  const good = single.split(", head to")[0] + ", seated on a throne, strict profile, full body";
  assert.deepEqual(errors(good, brief), []);
  for (const bad of [good + ", smiling", good.replace("profile", "front view"), good.replace("full body", "waist-up"), good.replace("throne", "bed")])
    assert.ok(errors(bad, brief).length, bad);
});

test("new graphs, saved plans, old plans and verbatim edited repeats", async t => {
  const e = await reliabilityEnv(t);
  for (const model of ["crimson-oath-v03", "duskrose"]) for (const size of ["standard", "wallpaper"] as const) {
    const plan = planV3("Casino", [model]);
    plan.frames[0].positive = dual;
    plan.frames[0].intent!.cast = ["blonde", "brunette"];
    const saved = validatePlan(plan, { models: [model], brief: casino });
    const [job] = buildJobs(saved, withResolution(e.graph, size), "test");
    assert.equal(job.graph["90:77"].inputs.text, dual);
    assert.equal(job.graph["90:75"].inputs.text, ANIMA_NEGATIVE);
    assert.deepEqual(graphImageSize(job.graph), [1440, size === "standard" ? 2176 : 2560]);
    job.graph["90:77"].inputs.text = single;
    assert.throws(() => checkArtwork(job.graph, saved.artRequirements));
    saved.frames[0].positive = single;
    assert.throws(() => validatePlan(JSON.parse(JSON.stringify(saved)), { models: [model] }));
    plan.frames[0].positive = "adult brunette, historical text";
    assert.equal(buildJobs(validatePlan(plan, { models: [model], lightFreedom: true }), e.graph, "old")[0].graph["90:77"].inputs.text, plan.frames[0].positive);
  }
  const dir = await e.make("repeat");
  const file = join(dir, "scene-01-v01.json");
  const side = JSON.parse(await readFile(file, "utf8"));
  side.artRequirements = requirements(casino);
  await writeFile(file, JSON.stringify(side));
  const repeat = (positive?: string) => e.app.inject({ method:"POST", headers:H, url:"/api/collections/repeat/frames/1/regenerate", payload:{sourceVariant:1,positive} });
  assert.notEqual((await repeat()).statusCode, 202);
  assert.equal(e.fake.submits.length, 0);
  const literal = "my own camera prompt";
  assert.equal((await repeat(literal)).statusCode, 202);
  await e.settle();
  assert.equal(JSON.parse(await readFile(join(dir,"scene-01-v03.json"),"utf8")).graph["90:77"].inputs.text, literal);
});

test("private CLI paths, Enhanced references, one corrective attempt and failure before rendering", async t => {
  const e = await reliabilityEnv(t);
  const record = join(e.root, "calls");
  const old = { ...process.env };
  try {
    process.env.TEMP = process.env.TMP = process.env.TMPDIR = join(e.root, "arm-B");
    const plan = planV3("Casino", models);
    const script = [
      "const fs=require('fs'), a=process.argv, prompt=fs.readFileSync(0,'utf8');",
      "const cwd=process.cwd(), args=a.slice(a.indexOf('exec'));",
      "fs.appendFileSync(a[1],JSON.stringify([cwd,args,process.env.TEMP,fs.readdirSync(cwd)])+'\\n');",
      "fs.writeFileSync(a[a.indexOf('-o')+1],prompt.includes('Correct the following')?a[3]:a[2]);",
    ].join("\n");
    const bad = JSON.stringify({collections:[plan]});
    plan.frames[0].positive = dual;
    plan.frames[0].intent!.cast = ["blonde", "brunette"];
    const run = (response: string) => generateBatch({models, count:1, enhanced:true, requireReference:true, theme:casino,
      launcher:{command:process.execPath,args:["-e",script,"--",record,bad,response]}});
    assert.equal((await run(JSON.stringify({collections:[plan]}))).plans[0].frames[0].positive, dual);
    await assert.rejects(run(bad), /both adult women/);
    const calls = await readFile(record,"utf8");
    assert.equal(calls.trim().split("\n").length, 4);
    assert.doesNotMatch(calls,/arm-B/);
    assert.match(calls,/mcp_servers.anima/);
    assert.equal(e.fake.submits.length,0);
  } finally { process.env = old; }
});
