import test from "node:test";
import assert from "node:assert/strict";
import { requirements } from "../src/artContract.ts";
import { validatePlan } from "../src/promptPlan.ts";
import { planV3 } from "./fixtures/strictPlan.ts";

function check(brief: string, shots: string[], excludeFull = false) {
  const models = shots.map(() => "duskrose");
  const plan = planV3("Scope", models);
  plan.frames.forEach((f, i) => {
    f.positive = "adult woman, 28 years old, large breasts, natural proportions, chestnut bob, direct eye contact, relaxed arms, " + shots[i];
    f.intent!.excludeFull = excludeFull;
    f.intent!.shot = shots[i].includes("full body") ? "full" : shots[i].includes("waist-up") ? "waist" : "free";
  });
  return validatePlan(plan, { brief, models, requireIntent: true });
}

test("a negative shot noun retains its framing complement independently of intent", () => {
  for (const brief of ["Без кадра в полный рост", "Без кадров в полный рост", "Без снимков в полный рост.", "Без улыбки не в полный рост", "No full body shot", "Without a shot of full body"]) {
    assert.deepEqual(requirements(brief).forbidden, ["full"]);
    for (const flag of [false, true]) {
      check(brief, ["knee-up portrait"], flag);
      check(brief + ", waist-up", ["waist-up portrait"], flag);
      check(brief + ", headshot", ["seated, headshot"], flag);
      assert.throws(() => check(brief, ["full body"], flag), /forbidden shot: full/);
    }
  }
  check("No tight portrait", ["full body"]);
  assert.throws(() => check("No tight portrait", ["tight portrait"]), /forbidden shot: portrait/);
});

test("independent expression, cast and per-frame exclusions", () => {
  for (const brief of ["Без улыбки в полный рост", "В полный рост без улыбки", "Without a smile, full body"]) {
    check(brief, ["full body"]);
    assert.throws(() => check(brief, ["full body, smiling"]));
    assert.throws(() => check(brief, ["waist-up"]));
  }
  for (const brief of ["Две девушки вместе без улыбки", "Без улыбки две девушки вместе"]) {
    assert.equal(requirements(brief).together, true);
    assert.throws(() => check(brief, ["full body"]));
  }
  const local = "Первая сцена без кадра в полный рост. Вторая сцена в полный рост.";
  check(local, ["knee-up", "full body"]);
  assert.throws(() => check(local, ["full body, blue coat", "full body"]), /forbidden shot/);
  const global = "Без кадров в полный рост. Вторая сцена в полный рост.";
  check(global, ["knee-up", "full body"]);
  assert.throws(() => check(global, ["full body, blue coat", "full body"]), /forbidden shot/);
});
