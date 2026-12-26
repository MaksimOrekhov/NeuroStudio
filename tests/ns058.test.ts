import test from "node:test";
import assert from "node:assert/strict";
import { requirements, sceneRules } from "../src/artContract.ts";
import { validatePlan } from "../src/promptPlan.ts";
import { planV3 } from "./fixtures/strictPlan.ts";
import { buildJobs, checkArtwork } from "../src/collection.ts";
import { loadWorkflow } from "../src/comfy.ts";

const waist = "waist-up portrait", full = "full-body", pair = " with an adult woman, 31 years old, blonde";
const base = "adult woman, 27 years old, chestnut bob, large breasts, natural proportions, ";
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
      check(brief,[waist + pair],flag);
      assert.throws(() => check(brief,[full + pair],flag), /forbidden shot: full/);
      assert.throws(() => check(brief,[waist],flag), /show both adult women/);
    }
    const local = "Первая сцена " + crop + ". Вторая сцена без кадра в полный рост и без улыбки";
    check(local,[waist,"headshot"],flag);
    assert.throws(() => check(local,[waist,"headshot, smiling"],flag), /frames\[1\] respect brief: unsmiling/);
    assert.throws(() => check(local,["headshot",waist],flag), /frames\[0\] respect brief: waist/);
    assert.throws(() => check(local,[waist,full],flag), /frames\[1\] forbidden shot: full/);
  }
});

test("automatic figure defaults, explicit requests and v2 graph replay", async () => {
  const graph = await loadWorkflow("workflows/anima-crimson-oath.api.json");
  const plan = check("", [waist]);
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
  frame.positive = original.replace("large breasts, natural proportions", "huge breast");
  delete frame.intent!.expression;
  const old = validatePlan(plan, { models: [frame.model] });
  assert.equal(buildJobs(old,graph,"saved")[0].graph["90:77"].inputs.text, frame.positive);
  frame.positive += ", voluptuous";
  assert.throws(() => buildJobs(old,graph,"invalid"), /voluptuous/);
});
