import { createHash } from "node:crypto";
import { ANIMA_NEGATIVE } from "../src/negativePrompt.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { requirements, sceneRules } from "../src/artContract.ts";
import { validatePlan } from "../src/promptPlan.ts";
import { planV3 } from "./fixtures/strictPlan.ts";
import { buildJobs, checkArtwork } from "../src/collection.ts";
import { loadWorkflow } from "../src/comfy.ts";

const waist = "waist-up portrait", full = "full-body", pair = " with an adult woman, 31 years old, blonde";
const base = "adult woman, 27 years old, chestnut bob, direct eye contact, relaxed arms, large breasts, natural proportions, ";
function check(brief: string, shots: string[], excludeFull = false) {
  const models = shots.map(() => "crimson-oath-v03");
  const plan = planV3("Boundary", models);
  plan.frames.forEach((f,i) => {
    f.positive = base + shots[i];
    f.intent!.excludeFull = excludeFull;
    if (shots[i].includes("blonde")) f.intent!.cast.push("blonde");
  });
  return validatePlan(plan, { models, brief, requireIntent: true });
}

test("scope distinguishes restrictive coordination from an unfinished predicate", async () => {
  const graph = await loadWorkflow("workflows/anima-crimson-oath.api.json");
  for (const sep of [" — ", " – ", " - ", "\n", "\r\n"]) for (const flag of [false,true]) {
    const crop = "Без кадра в полный рост" + sep + "и только по пояс";
    assert.deepEqual(requirements(crop).required, ["waist"]);
    const plan = check(crop,[waist],flag);
    assert.throws(() => check(crop,[full],flag), /forbidden shot: full/);
    assert.throws(() => check(crop,["headshot"],flag), /respect brief: waist/);
    const [job] = buildJobs(plan,graph,"scope");
    job.graph["90:77"].inputs.text = base + full;
    assert.throws(() => checkArtwork(job.graph,sceneRules(plan.artRequirements!,1)), /forbidden shot: full/);
    for (const brief of ["Не хочу, чтобы две девушки были" + sep + "в полный рост", "Без кадра в полный рост" + sep + "две девушки вместе"]) {
      check(brief,["knee-up" + pair],flag);
      assert.throws(() => check(brief,[full + pair],flag), /forbidden shot: full/);
      assert.throws(() => check(brief,[waist],flag), /show both adult women/);
    }
    const local = "Первая сцена " + crop + ". Вторая сцена без кадра в полный рост и без улыбки";
    check(local,[waist,"knee-up"],flag);
    assert.throws(() => check(local,[waist,"knee-up, smiling"],flag), /frames\[1\] respect brief: unsmiling/);
    assert.throws(() => check(local,["headshot",waist],flag), /frames\[0\] respect brief: waist/);
    assert.throws(() => check(local,[waist,full],flag), /frames\[1\] forbidden shot: full/);
  }
});

test("automatic figure defaults, explicit requests and v2 graph replay", async () => {
  const graph = await loadWorkflow("workflows/anima-crimson-oath.api.json");
  const plan = check("", ["knee-up"]);
  const frame = plan.frames[0];
  const validate = (brief = "") => validatePlan(plan, { brief, requireIntent: true, models: [frame.model] });
  const original = frame.positive;
  for (const bad of ["slim figure", "flat stomach", "voluptuous", "huge breast", "large breasts"]) {
    frame.positive = original + ", " + bad;
    assert.throws(() => validate());
    assert.throws(() => buildJobs(plan, graph, "bad"));
  }
  frame.positive = original.replace("natural proportions", "flat stomach");
  assert.throws(() => validate("Плоский живот"), /natural proportions/);
  frame.positive = original.replace("large breasts", "small breasts") + ", flat stomach";
  assert.equal(validate("Небольшая грудь, плоский живот").frames[0].positive, frame.positive);
  assert.throws(() => validate("По грудь"));
  plan.artRequirements!.version = 2;
  delete plan.artRequirements!.negativePolicy;
  frame.positive = original.replace("large breasts, natural proportions", "huge breast");
  delete frame.intent!.expression;
  const old = validatePlan(plan, { models: [frame.model] });
  assert.equal(buildJobs(old,graph,"saved")[0].graph["90:77"].inputs.text, frame.positive);
  frame.positive += ", voluptuous";
  assert.throws(() => buildJobs(old,graph,"invalid"), /voluptuous/);
});

test("Anima default is app-owned, explicit empty and historic graphs remain possible", async () => {
  assert.equal(createHash("sha256").update(ANIMA_NEGATIVE).digest("hex"), "4e9e8f8d4785786bd74a30d9d37d6bef633e9f5a63c47b8dd299ec684579ed19");
  const graph = await loadWorkflow("workflows/anima-crimson-oath.api.json");
  for (const model of ["crimson-oath-v03", "duskrose"]) for (const lightFreedom of [true,false]) {
    const models = [model];
    const raw = planV3("Owned", models);
    const plan = validatePlan(raw,{models,brief:"",lightFreedom,requireIntent:true});
    for (const override of [undefined, "", "custom"]) {
      const [job] = buildJobs(plan,graph,"test",1,undefined,undefined,undefined,override);
      assert.equal(job.graph["90:75"].inputs.text,override ?? ANIMA_NEGATIVE);
    }
    delete plan.artRequirements!.negativePolicy;
    assert.equal(buildJobs(plan,graph,"legacy")[0].graph["90:75"].inputs.text,"");
    raw.frames[0].negative = "model override";
    assert.throws(() => validatePlan(raw,{models,brief:"",lightFreedom,requireIntent:true}), /Negative Prompt/);
  }
});
