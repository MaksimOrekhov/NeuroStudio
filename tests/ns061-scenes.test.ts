import test from "node:test";
import assert from "node:assert/strict";
import { requirements } from "../src/artContract.ts";
import { planV3 } from "./fixtures/strictPlan.ts";
import { reliabilityEnv } from "./fixtures/reliability.ts";
import { planPrompt } from "../src/codex.ts";
import { COLLECTION_FORMATS, FORMAT_DIRECTION, type CollectionFormat } from "../src/collectionFormat.ts";
import { validatePlan } from "../src/promptPlan.ts";
import { buildJobs } from "../src/collection.ts";
import { ANIMA_NEGATIVE } from "../src/negativePrompt.ts";
import type { Composition } from "../src/composition.ts";
import type { Shot } from "../src/sceneIntent.ts";
import { autoMix } from "../src/imageModels.ts";
import { buildStartRequest, defaultForm } from "../web/src/request.ts";

const prompt = (theme: string, format: CollectionFormat, frames = 2) => {
  const request = buildStartRequest({ ...defaultForm(), theme, collectionFormat: format, frames });
  return planPrompt("", request.theme, [], 1, request.composition, autoMix(frames), true,
    "", "", "", "freedom", request.collectionFormat);
};
const series = (second = "chestnut bob") => {
  const plan = planV3("Harbor", autoMix(2));
  const f = plan.frames[1];
  f.positive = f.positive.replace("chestnut bob", second);
  f.heroine = f.heroine!.replace("chestnut bob", second);
  f.intent!.cast = [second];
  return plan;
};
const check = (p: ReturnType<typeof series>, brief = "", collectionFormat: CollectionFormat = "free", composition?: Composition) =>
  validatePlan(p, { models: autoMix(p.frames.length), brief, collectionFormat, composition, requireIntent: true });

test("D1 a local weather request preserves all four directions", () => {
  for (const theme of ["Маяк", "Маяк. Кадр 2 — дождь", "Harbor. Frame 2: rain"]) {
    const prompts = COLLECTION_FORMATS.map(format => prompt(theme, format));
    assert.equal(new Set(prompts).size, 4);
    COLLECTION_FORMATS.forEach((f,i) => assert.ok(prompts[i].includes(FORMAT_DIRECTION[f])));
  }
});

test("D1 verify recurring/distinct anchors only where the format governs identity", () => {
  const theme = "Маяк. Кадр 2 — дождь";
  for (const format of COLLECTION_FORMATS) {
    const same = series(), split = series("silver curls");
    check(format === "thematic" ? split : same, theme, format);
    if (format === "free") check(split, theme, format);
    else assert.throws(() => check(format === "thematic" ? same : split, theme, format), /identity/);
  }
  check(series(), "Одна и та же героиня. Кадр 2 — дождь", "thematic");
});

function framed(crop: string, shot: Shot, first = "full body") {
  const plan = series();
  plan.frames[0].positive = plan.frames[0].positive.replace("head to upper hips", first);
  plan.frames[1].positive = plan.frames[1].positive.replace("head-to-mid-thigh composition", crop);
  plan.frames[1].intent!.shot = shot;
  return plan;
}
test("D2 local endpoints supersede the shared crop through graph validation and replay", async t => {
  const e = await reliabilityEnv(t);
  for (const [phrase, crop, shot] of [
    ["по грудь","chest-up portrait","portrait"], ["по плечи","head and shoulders","portrait"],
    ["по пояс","waist-up","waist"], ["крупный портрет","face close-up","portrait"],
    ["по колено","knee-up","free"], ["до середины бедра","head to mid thigh","free"],
  ] as const) {
    const theme = "В полный рост. Кадр 2 — " + phrase;
    const saved = check(framed(crop,shot), theme);
    const replay = validatePlan(JSON.parse(JSON.stringify(saved)), { models: autoMix(2) });
    const jobs = buildJobs(replay, e.graph, "scope");
    assert.equal(jobs[1].graph["90:77"].inputs.text, saved.frames[1].positive);
    assert.throws(() => check(framed("full body","free"),theme), /frames\[1\].*crop/);
    assert.throws(() => check(framed(crop,shot,"waist-up"),theme), /frames\[0\].*crop/);
    assert.throws(() => check(framed(crop,"full"),theme), /conflicting|respect brief: full/);
  }
  check(framed("full body","full","chest-up"), "По грудь. Кадр 2 — в полный рост");
});

test("D2 explicit per-frame settings, inheritance, local brief and auto", () => {
  const c = { global:{framing:"full_body"}, scenes:[{}, {framing:"chest_up"}] };
  check(framed("chest-up","portrait"),"В полный рост","free",c);
  assert.throws(() => check(framed("full body","free"),"В полный рост","free",c), /crop/);
  c.scenes[1].framing = "inherit";
  check(framed("chest-up","portrait"),"Кадр 2 — по грудь","free",c);
  c.scenes[1].framing = "auto";
  check(framed("knee-up","free"),"","free",c);
});

function couple(gaze: string) {
  const p = planV3("Harbor",autoMix(1));
  p.frames[0].positive = "adult woman, 28 years old, auburn bob, adult woman, 29 years old, silver waves, large breasts, natural proportions, full body, arms folded, " + gaze;
  p.frames[0].intent!.cast = ["auburn bob","silver waves"];
  return p;
}
test("D3 mutual gaze is signed, distinct from viewer contact and local to the requested scene", () => {
  for (const theme of ["Две взрослые женщины смотрят друг на друга", "Two adult women looking at each other", "Two women gazing at one another", "looking at each other"]) {
    check(couple("looking at each other"),theme);
    for (const bad of ["direct eye contact","not looking at each other","looking away","eyes closed","looking at each other, direct eye contact"])
      assert.throws(() => check(couple(bad),theme), /gaze|exchange/);
  }
  check(couple("direct eye contact"),"Две женщины не смотрят друг на друга");
  check(couple("eyes meet the viewer"),"Две женщины");
  assert.throws(() => check(couple("direct eye contact"),"Кадр 1 — дождь","same-heroine"), /cast evidence/);
  assert.throws(() => check(couple("looking at each other"),"Две женщины"),/direct eye contact/);
  const p = couple("their eyes meet");
  p.frames.push({ ...couple("eyes closed").frames[0], frame:2, model:"duskrose" });
  check(p,"Две женщины смотрят друг на друга. Кадр 2 — глаза закрыты");
  assert.throws(() => check(p,"Две женщины смотрят друг на друга"),/frames\[1\].*gaze/);
});

test("D4 alternation needs a cast, including in English", () => {
  for (const theme of ["Alternate universe, quiet harbor","Parallel universe","Alternating lights","Чередуй ракурсы","Two women, alternating lights"]) {
    prompt(theme, "same-heroine",1);
    check(theme.startsWith("Two") ? couple("direct eye contact") : planV3("Sky",autoMix(1)),theme);
  }
  for (const theme of ["Чередуй двух героинь","Две девушки по очереди","Alternate the two women","Two heroines take turns","Two women alternating across frames"]) {
    assert.throws(() => prompt(theme, "free",1), /два кадра/);
    assert.throws(() => prompt(theme, "transformation"), /формат/);
    const p = series("silver curls");
    p.frames.forEach(f => f.intent!.alternating = true);
    check(p,theme);
    assert.throws(() => check(series(),theme), /alternat/);
  }
});

test("v1–v4 retain the saved positive, negative policy and manual overrides", async t => {
  const e = await reliabilityEnv(t);
  const models = autoMix(1);
  for (const version of [1,2,3,4] as const) {
    const plan = planV3("Earlier",models);
    const frame = plan.frames[0];
    const rules = requirements("",version === 4 ? {count:1} : undefined);
    rules.version = version;
    if (version < 3) {
      frame.positive = frame.positive.replace("large breasts","huge breast");
      delete rules.negativePolicy;
      delete frame.intent;
    }
    plan.artRequirements = rules;
    const saved = validatePlan(JSON.parse(JSON.stringify(plan)),{models});
    for (const override of [undefined,"","manual negative"]) {
      const job = buildJobs(saved,e.graph,"offline",1,undefined,undefined,undefined,override)[0];
      assert.equal(job.graph["90:77"].inputs.text,frame.positive);
      assert.equal(job.graph["90:75"].inputs.text,override ?? (version < 3 ? "" : ANIMA_NEGATIVE));
    }
  }
});

test("D5 only affirmative endpoints establish the crop, including at the final graph", async t => {
  const e = await reliabilityEnv(t);
  const make = (crop:string) => {
    const p = planV3("Sky",autoMix(1));
    p.frames[0].positive = p.frames[0].positive.replace("head to upper hips",crop);
    return p;
  };
  for (const neg of ["not a full body shot","no head to mid thigh","without hips visible","not knee-up","hands on hips","full length gown"])
    assert.throws(() => check(make(neg)), /lower abdomen/);
  check(make("knee-up, not a close-up"));
  check(make("not a full body shot, waist-up portrait"),"Не в полный рост, по пояс");
  check(make("not waist-up but full body"),"В полный рост");
  const plan = check(make("full body"),"В полный рост");
  for (const value of [undefined, "", "manual"]) {
    const [job] = buildJobs(plan,e.graph,"offline",1,undefined,undefined,undefined,value);
    assert.equal(job.graph["90:75"].inputs.text,value ?? ANIMA_NEGATIVE);
  }
  plan.frames[0].positive = make("not a full body shot").frames[0].positive;
  assert.throws(() => buildJobs(plan,e.graph,"offline"), /crop|respect brief/);
});
