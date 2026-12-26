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
test("size instructions are distinct from clothing, props, gesture and framing", () => {
  const small = solo.replace("large breasts","small breasts");
  for (const brief of ["У героини небольшой бюст", "маленькая грудь", "не большая грудь", "small bust", "no large breasts", "flat chest"]) {
    check(brief,small);
    assert.throws(() => check(brief,small.replace("natural proportions","flat stomach")), /natural proportions/);
  }
  for (const brief of ["Руки на груди", "брошь на груди", "по грудь", "Портрет до груди", "hands on her chest", "bust portrait", "breast pocket"]) {
    const normal = /портрет|portrait|по грудь/i.test(brief) ? solo.replace("head to mid-thigh","chest-up portrait") : solo;
    check(brief,normal);
    assert.throws(() => check(brief,normal.replace("large breasts","small breasts")), /must contain "large breasts"/);
  }
  const local = "Первая сцена небольшой бюст. Вторая сцена брошь на груди.";
  check(local,small,solo);
  assert.throws(() => check(local,small,small + ", green brooch"),/frames\[1\] must contain "large breasts"/);
  check("Две девушки вместе, у первой небольшой бюст, у второй большая грудь", small + " with an adult woman, 32 years old, blonde, large breasts");
});
