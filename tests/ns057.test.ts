import test from "node:test";
import assert from "node:assert/strict";
import { requirements } from "../src/artContract.ts";
import { validatePlan } from "../src/promptPlan.ts";
import { planV3 } from "./fixtures/strictPlan.ts";

function check(brief: string, views: string[], excludeFull = false) {
  const models = views.map(() => "crimson-oath-v03");
  const plan = planV3("Scope", models);
  plan.frames.forEach((f, i) => {
    const view = views[i];
    f.intent!.excludeFull = excludeFull;
    f.intent!.shot = view.includes("full") ? "full" : view.includes("waist") ? "waist" : "free";
    f.positive = "adult woman, 28 years old, large breasts, natural proportions, chestnut bob, direct eye contact, relaxed arms, " + view;
    if (view.includes("blonde")) f.intent!.cast.push("blonde");
  });
  return validatePlan(plan, { models, brief, requireIntent: true });
}

const waist = "waist-up portrait", full = "full-body", pair = " with an adult woman, 30 years old, blonde";
const noFull = "Без кадра в полный рост";

test("independent crop and cast after a completed exclusion", () => {
  for (const sep of [", ", ". ", " — ", " – ", " - ", "\n", "\r\n"]) {
    const crop = noFull + sep + "только по пояс";
    const cast = noFull + sep + "Две девушки вместе";
    assert.deepEqual(requirements(crop).required, ["waist"]);
    assert.deepEqual(requirements(crop).forbidden, ["full"]);
    assert.equal(requirements(cast).together, true);
    for (const flag of [false, true]) {
      check(crop, [waist], flag);
      assert.throws(() => check(crop, [full], flag), /forbidden shot: full/);
      assert.throws(() => check(crop, ["headshot"], flag), /respect brief: waist/);
      check(cast, ["knee-up" + pair], flag);
      assert.throws(() => check(cast, [waist], flag), /show both adult women/);
      assert.throws(() => check(cast, [full + pair], flag), /forbidden shot: full/);
    }
  }
});

test("soft wraps, compounds, dependent clauses and expression", () => {
  for (const brief of ["Без кадра\nв полный рост", "Без кадра в полный\r\nрост", "No full-body shot — waist-up"]) {
    check(brief, [brief.includes("waist-up") ? waist : "knee-up"]);
    assert.throws(() => check(brief, [full]), /forbidden shot: full/);
  }
  check("Без улыбки — в полный рост", [full]);
  assert.throws(() => check("Без улыбки — в полный рост", [waist]), /respect brief: full/);
  for (const [brief, view] of [["Без улыбки — в полный рост", full], [noFull + " и без улыбки", "knee-up"]]) {
    check(brief, [view]);
    assert.throws(() => check(brief, [view + ", smiling"]), /respect brief: unsmiling/);
  }
  assert.throws(() => check(noFull + " и без улыбки", [full]), /forbidden shot: full/);
  assert.throws(() => check("Не хочу,\nчтобы была длинная шея", [waist + ", long neck"]), /neck/);
});

test("local requirements retain global scope elsewhere", () => {
  const brief = noFull + " — только по пояс. Вторая сцена в полный рост.";
  check(brief, [waist, full]);
  assert.throws(() => check(brief, ["headshot", full]), /frames\[0\] respect brief: waist/);
  const local = "Первая сцена без кадра в полный рост\nДве девушки вместе. Вторая сцена в полный рост.";
  check(local, ["knee-up" + pair, full]);
  assert.throws(() => check(local, [waist, full]), /frames\[0\] show both adult women/);
});
