import { ANIMA_NEGATIVE } from "../src/negativePrompt.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { planV3 } from "./fixtures/strictPlan.ts";
import { validatePlan } from "../src/promptPlan.ts";
import { advisory, requirements, sceneRules } from "../src/artContract.ts";
import { artisticInstructions, planPrompt, planSchema } from "../src/codex.ts";
import { buildJobs, checkArtwork } from "../src/collection.ts";
import { loadWorkflow } from "../src/comfy.ts";
import type { Shot } from "../src/sceneIntent.ts";

const models = ["duskrose"];
const base = "adult woman, 28 years old, large breasts, natural proportions, chestnut bob, fitted jacket, feminine silhouette";
function check(brief: string, text: string, shot: Shot = "free", pair = false) {
  const plan = planV3("Scope", models);
  const f = plan.frames[0];
  f.positive = text + ", arms relaxed" + (text.includes("profile") ? "" : ", direct eye contact") + (shot === "free" ? ", knee-up" : "");
  f.intent!.shot = shot;
  f.intent!.expression = "neutral";
  if (pair) f.intent!.cast.push("blonde");
  return validatePlan(plan, { brief, models, requireIntent: true });
}

test("negating expression leaves cast, framing and other positive cues intact", () => {
  const both = base + " together with an adult woman, 31 years old, blonde";
  for (const brief of ["Две девушки вместе без улыбки", "Без улыбки две девушки вместе", "Без украшений две девушки вместе без улыбки", "Two women together without a smile", "No smile, two women together"]) {
    check(brief, both, "free", true);
    assert.throws(() => check(brief, base));
    assert.throws(() => check(brief, both + ", smiling", "free", true));
  }
  for (const [brief, shot, view] of [
    ["Портрет по пояс без улыбки", "waist", "waist-up portrait"],
    ["Без украшений в полный рост без улыбки", "full", "full body"],
    ["В полный рост без улыбки", "full", "full body"],
    ["Без улыбки — в полный рост", "full", "full body"],
    ["Without a smile, waist-up portrait", "waist", "waist-up portrait"],
    ["Full body without smiling", "full", "full body"],
    ["Строгий профиль в полный рост без улыбки и без украшений", "full", "full body, strict profile"],
  ] as const) {
    check(brief, base + ", " + view, shot);
    assert.throws(() => check(brief, base + ", " + view + ", smiling", shot));
    assert.throws(() => check(brief, base));
  }
});

test("global crop and local expression exception survive graph assembly", async () => {
  const models = ["duskrose","crimson-oath-v03"];
  const plan = planV3("Expression", models);
  const brief = "В полный рост без улыбки. Вторая сцена с улыбкой.";
  plan.frames.forEach((f,i) => {
    f.positive = base + ", arms relaxed, direct eye contact, full body, " + (i ? "smiling" : "neutral expression");
    f.intent!.expression = i ? "smiling" : "neutral";
  });
  const result = validatePlan(plan,{brief,models,requireIntent:true});
  const jobs = buildJobs(result,await loadWorkflow("workflows/anima-crimson-oath.api.json"),"test",2);
  for (const job of jobs) {
    assert.equal(job.graph["90:75"].inputs.text, ANIMA_NEGATIVE);
    const rules = sceneRules(result.artRequirements!, job.frame, plan.frames[job.frame-1].intent);
    job.graph["90:77"].inputs.text += ", VoLuPtUoUs";
    assert.throws(() => checkArtwork(job.graph,rules), /voluptuous/);
  }
  plan.frames[0].positive += ", smiling";
  assert.throws(() => validatePlan(plan,{brief,models,requireIntent:true}));
});

test("current contract blocks standalone amplifier in new prompts only", async () => {
  const plan = check("",base);
  for (const value of ["voluptuous","VOLUPTUOUS","(Voluptuous:1.2)","huge breast","huge breasts"])
    assert.throws(() => check("",base + ", " + value));
  assert.throws(() => check("",base.replace("large breasts","huge breasts")));
  assert.throws(() => check("",base.replace("large breasts","")));
  assert.equal(plan.artRequirements!.version,4);
  plan.artRequirements!.version = 1;
  delete plan.frames[0].intent;
  plan.frames[0].positive = base.replace("large breasts", "huge breast") + ", voluptuous";
  const loaded = validatePlan(JSON.parse(JSON.stringify(plan)), {models});
  const [job] = buildJobs(loaded,await loadWorkflow("workflows/anima-crimson-oath.api.json"),"legacy");
  assert.equal(job.graph["90:77"].inputs.text,plan.frames[0].positive);
  assert.equal(advisory("Voluptuous figure\nBlue jacket",requirements("")),"Blue jacket");
  for (const [director,enhanced,custom] of [["classic",false,false],["freedom",false,false],["freedom",true,false],["freedom",false,true],["freedom",true,true]] as const) {
    const instructions = await artisticInstructions(director,enhanced,custom);
    const prompt = planPrompt(instructions, "", [], 1, undefined, models, true,"voluptuous forms","VOLUPTUOUS body");
    assert.doesNotMatch(prompt,/voluptuous (forms|body)/i);
    const schema = await planSchema(models,undefined,undefined,director) as any;
    const desc = schema.properties.frames.items.properties.positive.description;
    assert.ok(prompt.includes(desc) && desc.includes('Exclude the standalone word "voluptuous"'));
  }
});
