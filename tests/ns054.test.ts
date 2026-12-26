import test from "node:test";
import assert from "node:assert/strict";
import { requirements, sceneRules, violations } from "../src/artContract.ts";
import { planV3 } from "./fixtures/strictPlan.ts";
import { validatePlan } from "../src/promptPlan.ts";
import { buildJobs, checkArtwork } from "../src/collection.ts";
import { loadWorkflow } from "../src/comfy.ts";
import { planSchema } from "../src/codex.ts";

const a = "adult woman, 28 years old, large breasts, natural proportions, blonde in red";
const b = "adult woman, 30 years old, large breasts, natural proportions, brunette in black";
const both = a + " together with " + b.replace("large breasts, natural proportions, ", "");
const waist = a + ", waist-up portrait";
const full = a + ", full body";
const neck = a + ", elegant long neck";
const accepted = (brief: string, text: string) => assert.deepEqual(violations(text, requirements(brief)), [], brief);
const rejected = (brief: string, text: string) => assert.ok(violations(text, requirements(brief)).length, brief);

test("P1 signed conditions and contrast across comma and newline", () => {
  for (const brief of ["Не в полный рост, портрет по пояс", "Not full body, waist-up portrait", "Без полного роста, по пояс"]) {
    accepted(brief, waist);
    rejected(brief, full);
  }
  for (const brief of ["Не две девушки, а одна", "Not two women, just one", "Не две героини,\nа одна"]) {
    accepted(brief, a);
    rejected(brief, both);
  }
  for (const brief of ["Не хочу, чтобы у неё была длинная шея", "Не хочу,\nчтобы была длинная шея", "I don't want her to have a long neck", "long hair and a necklace", ""]) {
    accepted(brief, a + ", long hair, long necklace, square neckline");
    rejected(brief, neck);
  }
  for (const brief of ["Хочу длинную шею", "Give her a long neck", "Удлини шею"]) accepted(brief, neck);
  accepted("Не длинная шея, а длинные волосы. В полный рост", full + ", long hair");
  rejected("В полный рост. Не в полный рост.", full);
  rejected("Хочу длинную шею", a + ", no long neck");
});

function check(brief: string, shots: string[], alternating = false) {
  const models = shots.map(() => "duskrose");
  const plan = planV3("Scenes", models);
  plan.frames.forEach((f,i) => {
    f.positive = shots[i] + ", direct eye contact, arms relaxed, " + (shots[i].includes("waist-up") || shots[i].includes("full body") ? "" : "knee-up, ") + "moment " + i;
    f.intent!.cast = ["blonde", "brunette"].filter(x => shots[i].includes(x));
    f.intent!.alternating = alternating;
    f.intent!.shot = shots[i] === full ? "full" : shots[i] === waist ? "waist" : "free";
  });
  return validatePlan(plan, { models, brief, requireIntent: true });
}

test("P2 actual alternating roles, explicit start, odd length and separate shots", () => {
  const theme = "Две девушки по очереди. Блондинка в красном и брюнетка в чёрном.";
  for (const shots of [[a,b,a,b],[b,a,b,a],[a,b,a]]) check(theme, shots, true);
  for (const shots of [[a,a,b,b],[a,b,b,a],[b,b,a]]) assert.throws(() => check(theme, shots, true), /adjacent/);
  assert.throws(() => check(theme + " Начни с брюнетки", [a,b], true), /starting/);
  check(theme + " Начни с брюнетки", [b,a], true);
  check(theme.replace("по очереди","по одной в разных кадрах"), [a,a,b,b]);
  assert.throws(() => check(theme,[a,b.replace("black","red")],true), /separate shots/);
});

test("P2 global scope, shot exceptions and cast changes", () => {
  const brief = "Первая сцена в полный рост, вторая портрет";
  check(brief, [full,a + ", portrait"]);
  assert.throws(() => check(brief, [waist,full]));
  check("Без улыбки. Все кадры в полный рост. Вторая сцена по пояс", [full,waist,full]);
  assert.throws(() => check("Без улыбки. Все кадры в полный рост. Вторая сцена по пояс", [full,waist+", smiling",full]));
  check("First scene one woman, second scene two women together", [a,both]);
  assert.throws(() => check("First scene one woman, second scene two women together", [both,a]));
});

test("schema, misleading intent, saved scene number, original neighbors and seed variants", async () => {
  const schema = await planSchema(["duskrose"]) as any;
  assert.ok(schema.properties.frames.items.required.includes("intent"));
  const plan = check("Две девушки по очереди. Блондинка в красном и брюнетка в чёрном.",[a,b,a],true);
  const jobs = buildJobs(plan, await loadWorkflow("workflows/anima-crimson-oath.api.json"), "fixture", 2);
  assert.deepEqual(jobs.map(j => j.frame), [1,1,2,2,3,3]);
  const repeat = JSON.parse(JSON.stringify(sceneRules(plan.artRequirements!,2,plan.frames[1].intent,plan.frames)));
  assert.equal(repeat.sourceFrame,2);
  assert.deepEqual(repeat.neighbors, ["blonde","blonde"]);
  checkArtwork(jobs[3].graph, repeat);
  assert.throws(() => checkArtwork(jobs[0].graph, repeat));
  plan.frames[1].positive = a + ", walking";
  assert.throws(() => validatePlan(plan,{models:plan.frames.map(f=>f.model)}), /cast evidence/);
  const malicious = check("Не две девушки, а одна",[a]);
  malicious.frames[0].intent!.longNeck = true;
  malicious.frames[0].positive = neck;
  assert.throws(() => validatePlan(malicious,{models:["duskrose"]}));
});
