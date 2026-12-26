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
