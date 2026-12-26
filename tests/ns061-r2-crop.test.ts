import assert from "node:assert/strict";
import test from "node:test";
import { requirements } from "../src/artContract.ts";
import { buildJobs } from "../src/collection.ts";
import { loadWorkflow } from "../src/comfy.ts";
import type { Composition } from "../src/composition.ts";
import { autoMix } from "../src/imageModels.ts";
import { validatePlan } from "../src/promptPlan.ts";
import { planV3 } from "./fixtures/strictPlan.ts";

const graph = await loadWorkflow("workflows/anima-crimson-oath.api.json");

function check(brief: string, shots: string[], expected: (string | undefined)[], composition?: Composition) {
  const count = shots.length;
  const models = autoMix(count);
  const rules = requirements(brief, { count, composition });
  assert.deepEqual(rules.defaults?.map(d => d.crop), expected, brief);
  const raw = planV3("Boundary", models);
  raw.frames.forEach((f,i) => {
    f.positive = "adult woman, 28 years old, chestnut bob, large breasts, natural proportions, arms folded, direct eye contact, "
      + shots[i] + ", scene " + (i+1);
  });
  const validate = () => validatePlan(raw, { models, brief, composition, requireIntent: true });
  const plan = validate();
  for (const job of buildJobs(plan,graph,"offline"))
    assert.equal(job.graph["90:77"].inputs.text,raw.frames[job.frame-1].positive);

  // The graph builder must independently reject the same wrong boundary.
  for (const [i,f] of raw.frames.entries()) {
    const original = f.positive;
    const wrong = expected[i] === "full_body" ? "knee-up" : expected[i] ? "full body" : "chest-up";
    f.positive = original.replace(shots[i],wrong);
    const reason = expected[i] ? /requested crop/ : /lower abdomen/;
    assert.throws(validate,reason,brief);
    assert.throws(() => buildJobs({ ...raw, artRequirements:rules },graph,"invalid"),reason,brief);
    f.positive = original;
  }
}

test("P2 crop: a local garment length leaves the inherited full shot intact", () => {
  check("В полный рост. Кадр 2 — красное платье по колено",
    ["full body","full body, red knee-length dress"],["full_body","full_body"]);
  check("Full body. Frame 2 — a skirt down to her knees",
    ["full body","full body, skirt to her knees"],["full_body","full_body"]);
  check("Head to mid-thigh. Frame 2 — full-length silk gloves",
    ["head-to-mid-thigh","head-to-mid-thigh, full-length silk gloves"],["head_to_mid_thigh","head_to_mid_thigh"]);
});

test("P2 crop: bare lengths and accessory positions describe objects, not frame endpoints", () => {
  for (const [brief,detail] of [
    ["Пальто до середины бедра","mid-thigh coat"],
    ["Юбка по колено","knee-length skirt"],
    ["Сапоги по колени","knee-high boots"],
    ["Чулки до середины бедра","stockings reaching mid-thigh"],
    ["Волосы по плечи","shoulder-length hair"],
    ["Волосы до талии","waist-length hair"],
    ["Коса по пояс","braid down to her waist"],
    ["Подвеска до груди","pendant at her chest"],
    ["Накидка по плечи","shawl at her shoulders"],
    ["A knee-length dress","knee-length dress"],
    ["A mid-thigh coat","mid-thigh coat"],
    ["A full-length gown","full-length gown"],
    ["Boots up to her knees","boots to her knees"],
    ["Hair falling to mid-thigh","hair down to mid-thigh"],
    ["Stockings ending at the knees","stockings ending at her knees"],
    ["A pendant hanging to her chest","pendant down to her chest"],
    ["A satchel at her thighs","satchel at her thighs"],
  ]) {
    const r = requirements(brief);
    assert.ok(!r.required.some(k => k === "waist" || k === "full"), brief);
    check(brief,["head to upper hips, " + detail],[undefined]);
  }
});

test("P2 crop: explicit shot endpoints and abbreviated scene overrides still constrain the graph", () => {
  for (const [brief,shot,crop] of [
    ["Кадр по колено","knee-up","knee_up"],
    ["Кадр до середины бедра","head to mid-thigh","head_to_mid_thigh"],
    ["Портрет до груди, волосы до талии","chest-up portrait","chest_up"],
    ["Платье по колено, кадр по пояс","waist-up","waist_up"],
    ["Покажи героиню по колено","knee-up","knee_up"],
    ["Knee-up shot, mid-thigh coat","knee-up","knee_up"],
    ["Shot ending at her knees","shot ending at her knees","knee_up"],
    ["Frame cropped at mid-thigh","head to mid-thigh","head_to_mid_thigh"],
    ["Full-length side view","full body","full_body"],
  ]) check(brief,[shot],[crop]);
  check("Не в полный рост. Кадр по пояс",["waist-up, full-length gloves"],["waist_up"]);
  check("В полный рост. Кадр 2 — по грудь",["full body","chest-up"],["full_body","chest_up"]);
  check("По пояс. Кадр 2 — до середины бедра",["waist-up","head-to-mid-thigh"],["waist_up","head_to_mid_thigh"]);
});

test("P2 crop: manual scene, inherited setting, Auto and explicit local shot remain distinct", () => {
  const global = { framing:"full_body" };
  const brief = "Кадр 2 — платье по колено";
  check(brief,["full body","full body"],["full_body","full_body"],{global});
  check(brief,["full body","waist-up"],["full_body","waist_up"],{global,scenes:[{},{framing:"waist_up"}]});
  check(brief,["full body","head to upper hips"],["full_body",undefined],{global,scenes:[{},{framing:"auto"}]});
  check("Кадр 2 — по колено",["full body","knee-up"],["full_body","knee_up"],{global});
});
