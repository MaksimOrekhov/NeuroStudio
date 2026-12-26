import test from "node:test";
import assert from "node:assert/strict";
import { requirements } from "../src/artContract.ts";
import { validatePlan } from "../src/promptPlan.ts";
import { planV3 } from "./fixtures/strictPlan.ts";

const solo = "adult woman, 28 years old, chestnut bob, large breasts, natural proportions, head to mid-thigh, direct eye contact, arms relaxed";
const pair = solo + " with an adult woman, 30 years old, blonde";
function check(brief: string, ...texts: string[]) {
  const models = texts.map(() => "crimson-oath-v03");
  const plan = planV3("Scope", models);
  plan.frames.forEach((f,i) => {
    f.positive = texts[i];
    if (texts[i].includes("blonde")) f.intent!.cast.push("blonde");
  });
  return validatePlan(plan,{brief,models,requireIntent:true});
}

test("negated co-presence does not prescribe alternation or negate independent framing", () => {
  for (const brief of ["Не хочу, чтобы две девушки были вместе", "Не хочу, чтобы две девушки были в одном кадре",
    "I don't want two women to be together", "I do not want two women in the same frame"]) {
    assert.equal(requirements(brief).separate,true);
    assert.equal(requirements(brief).alternating,false);
    check(brief,solo,solo + ", blue jacket");
    assert.throws(() => check(brief,pair),/one heroine/);
    const local = "Первая сцена две девушки вместе. Вторая сцена " + brief;
    check(local,pair,solo);
    assert.throws(() => check(local,pair,pair + ", indoors"),/frames\[1\] show one heroine/);
  }
  for (const sep of [" ", "\n", "\r\n"]) for (const brief of [
    "Не хочу, чтобы две девушки были" + sep + "в полный рост",
    "I don't want two women to be" + sep + "full-body",
    "Без кадра в полный рост — и две девушки вместе"]) {
    check(brief,pair);
    assert.throws(() => check(brief,solo),/both adult women/);
    assert.throws(() => check(brief,pair.replace("head to mid-thigh","full body")),/forbidden shot: full/);
  }
});
