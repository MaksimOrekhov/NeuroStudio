import test from "node:test";
import assert from "node:assert/strict";
import { validatePlan } from "../src/promptPlan.ts";
import { requirements } from "../src/artContract.ts";
import type { Composition } from "../src/composition.ts";
import { planV3 } from "./fixtures/strictPlan.ts";

function check(brief: string, shots: string[], composition?: Composition) {
  const models = shots.map(() => "crimson-oath-v03");
  const plan = planV3("Review", models);
  plan.frames.forEach((f,i) => {
    f.positive = "adult woman, 28 years old, chestnut bob, large breasts, natural proportions, " + shots[i] + ", scene " + (i+1);
  });
  return validatePlan(plan, { brief, models, composition, requireIntent: true });
}

const gaze = (s: string) => "knee-up, arms relaxed, " + s;
const direct = gaze("direct eye contact");
const away = gaze("looking away");
const closed = gaze("eyes closed");

test("R2 gaze polarity in briefs and final positives", () => {
  for (const brief of ["Не смотрит в сторону", "Не хочу, чтобы смотрела вдаль", "Не хочу,\nчтобы смотрела вдаль",
    "Не закрывает глаза", "not looking away", "I don't want her to look away", "without closed eyes", "Взгляд через плечо"]) {
    assert.ok(!requirements(brief).required.includes("away"));
    check(brief,[direct]);
    assert.throws(() => check(brief,[away]), /eye contact/);
    assert.throws(() => check(brief,[closed]), /eye contact/);
  }
  check("",[gaze("looking back over her shoulder at the viewer, not looking away")]);
  for (const denied of ["not looking at the viewer", "doesn't look at the viewer", "without direct eye contact",
    "no direct eye contact", "avoiding direct eye contact", "not looking away"]) {
    assert.throws(() => check("",[gaze(denied)]), /eye contact/);
  }
  assert.throws(() => check("",[direct + ", not looking at the viewer"]),/contradictory gaze/);
});

test("R2 explicit gaze and local exceptions override only the intended scenes", () => {
  for (const brief of ["Взгляд в сторону", "Смотрит вдаль", "looking away", "Не смотрит на зрителя", "not looking at the viewer"]) {
    check(brief,[away]);
    assert.throws(() => check(brief,[direct]), /requested gaze/);
  }
  for (const brief of ["Закрытые глаза", "eyes closed"]) {
    check(brief,[closed]);
    assert.throws(() => check(brief,[gaze("eyes not closed")]), /requested gaze/);
    assert.throws(() => check(brief,[direct]), /requested gaze/);
  }
  for (const brief of ["Смотрит в сторону. Вторая сцена не смотрит в сторону. Третья сцена закрытые глаза",
    "Looking away. Second frame direct eye contact. Third frame eyes closed"]) {
    const plan = check(brief,[away,direct,closed,away]);
    validatePlan(JSON.parse(JSON.stringify(plan)), {models:plan.frames.map(f=>f.model)});
    assert.throws(() => check(brief,[away,away,closed,away]), /frames\[1\].*eye contact/);
    assert.throws(() => check(brief,[away,direct,closed,direct]), /frames\[3\].*requested gaze/);
  }
  check("Взгляд на зрителя. Вторая сцена смотрит в сторону",[direct,away]);
  check("Без улыбки — взгляд в сторону",[away]);
  assert.throws(() => check("Взгляд в сторону",[gaze("not looking away")]),/requested gaze/);
});

test("R2 hand, garment and object locations are independent of crop evidence", () => {
  const waist = {global:{framing:"waist_up"}};
  for (const where of ["hands at her hips", "hands on her hips", "hands at her waist", "hands at her thighs",
    "hands resting at her knees", "hands at her chest", "hands on her shoulders", "skirt to her knees",
    "satchel at her thighs", "pendant to her chest level", "jacket cropped at her waist", "shawl at her shoulders",
    "belt at the hips", "scarf down to her lower abdomen", "three-quarter length sleeves", "full-length silk gloves"]) {
    const body = "direct eye contact, " + (where.startsWith("hands") ? "" : "arms relaxed, ") + where;
    check("",["waist-up, " + body],waist);
    check("",["head to upper hips, " + body]);
    assert.throws(() => check("",[body]), /show lower abdomen/, where);
    assert.throws(() => check("",[body],waist), /requested crop: waist_up/, where);
  }
  for (const [framing, detail] of [["head_to_mid_thigh","bag at her thighs"],["knee_up","coat down to her knees"],
    ["chest_up","pendant to her chest level"],["head_and_shoulders","scarf at her shoulders"]]) {
    assert.throws(() => check("",["direct eye contact, arms relaxed, " + detail],{global:{framing}}),/requested crop/);
  }
});

test("R2 concrete manual framing, explicit boundaries, inheritance and auto", () => {
  for (const [framing, view] of [["face_close_up","face close-up"],["head_and_shoulders","head and shoulders"],
    ["chest_up","framed to the chest"],["waist_up","from the waist up"],["head_to_mid_thigh","head-to-mid-thigh"],
    ["knee_up","shot ending at her knees"],["full_body","head to toe"],["wide_environmental_composition","full-length side view"]]) {
    const setting = {global:{framing}};
    check("",[view + ", hands at her hips, direct eye contact"],setting);
    assert.throws(() => check("",[framing === "full_body" ? "waist-up, arms relaxed, direct eye contact" : "arms relaxed, direct eye contact"],setting),/crop/);
  }
  const waist = "waist-up, direct eye contact, hands at her hips";
  const config = {global:{framing:"waist_up"},scenes:[{framing:"inherit"},{framing:"auto"},{framing:"knee_up"}]};
  const plan = check("",[waist,"framed to upper hips, direct eye contact, hands at her waist",direct],config);
  validatePlan(JSON.parse(JSON.stringify(plan)), {models:plan.frames.map(f=>f.model)});
  assert.throws(() => check("",[waist,waist,direct],config),/frames\[1\] show lower abdomen/);
  assert.throws(() => check("",[waist + ", framed to her thighs"],config),/requested crop: waist_up/);
});
