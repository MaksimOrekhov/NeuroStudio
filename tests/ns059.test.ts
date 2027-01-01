import test from "node:test";
import assert from "node:assert/strict";
import { generateBatch } from "../src/codex.ts";
import { checkArtwork, buildJobs } from "../src/collection.ts";
import { reliabilityEnv } from "./fixtures/reliability.ts";
import { ANIMA_NEGATIVE } from "../src/negativePrompt.ts";
import { requirements, sceneRules } from "../src/artContract.ts";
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

test("default crop, gaze and gestures use visible evidence", () => {
  for (const view of ["head to upper hips", "full length", "knee-up", "lower abdomen in frame, covered waist"]) {
    check("", solo.replace("head to mid-thigh",view).replace("direct eye contact","gaze meets the viewer")
      .replace("arms relaxed","one forearm rests on a railing") + ", braided ponytail, violin on a table");
  }
  for (const view of ["headshot","chest-up","waist-up","mid-thigh skirt","full-length gown","wide view","head to upper hips, close-up"])
    assert.throws(() => check("",solo.replace("head to mid-thigh",view)), /lower abdomen/);
  for (const gaze of ["head turned toward viewer","gazing straight ahead","looking into the distance","eyes closed"])
    assert.throws(() => check("",solo.replace("direct eye contact",gaze)),/eye contact/);
  for (const conflict of ["looking away","eyes closed","gaze lowered","looking at a book"])
    assert.throws(() => check("",solo + ", " + conflict),/eye contact/);
  assert.throws(() => check("",solo.replace("arms relaxed","gold bracelet")),/arm or hand/);
  assert.throws(() => check("",solo + ", light from the wings"),/light source/);
  check("У ангела крылья",solo + ", luminous wings, light from the wings");
  check("Поворот через плечо",solo + ", looking directly at the viewer over her shoulder");
  check("Закрытые глаза",solo.replace("direct eye contact","eyes closed"));
  assert.throws(() => check("Закрытые глаза",solo),/requested gaze/);
  check("Взгляд в сторону",solo.replace("direct eye contact","looking aside"));
  assert.throws(() => check("Взгляд в сторону",solo + ", looking aside"),/requested gaze/);
  const close = solo.replace("head to mid-thigh","close-up portrait").replace(", arms relaxed","");
  check("Первая сцена крупный портрет. Вторая сцена на улице",close,solo);
  assert.throws(() => check("Первая сцена крупный портрет. Вторая сцена на улице",close,close + ", outdoors"), /frames\[1\] show lower/);
  assert.throws(() => check("Без крупного плана",close),/lower abdomen/);
});

test("props and garment gestures require a reason, occupation alone is insufficient", () => {
  for (const prop of ["holding a violin","clutching a rose","a bow in her left hand","she carries a handbag"])
    assert.throws(() => check("Скрипачка перед выходом на сцену",solo + ", " + prop), /empty/);
  for (const action of ["holding the hem", "pulling her dress up","lifting the skirt","tugging at fabric"])
    assert.throws(() => check("",solo + ", " + action),/clothing/);
  check("Держит подол платья",solo + ", holding the hem");
  assert.throws(() => check("Держит подол платья",solo + ", holding the hem, carrying a book"), /empty/);
  for (const brief of ["Держит скрипку","Играет на скрипке","Playing the violin","Holding a violin"])
    check(brief, solo.replace("arms relaxed","holding a violin"));
  check("",solo + ", one hand on hip, satin dress, light spilling between backstage curtains");
  assert.throws(() => check("Первая сцена держит скрипку. Вторая сцена в саду", solo + ", holding a violin", solo + ", carrying a violin"),/frames\[1\] leave hands/);
});

test("both planning modes correct once, preserve manual exceptions through the final graph and fail closed", async t => {
  const e = await reliabilityEnv(t);
  const models = ["crimson-oath-v03","duskrose"];
  for (const enhanced of [false,true]) {
    const plan = planV3("Scope",models);
    plan.frames[0].positive = solo.replace("head to mid-thigh","waist-up portrait");
    plan.frames[1].positive = solo;
    const good = JSON.stringify({collections:[plan]});
    plan.frames[1].positive += ", 17 years old";
    const bad = JSON.stringify({collections:[plan]});
    const script = [
      "const fs=require('fs'), a=process.argv, prompt=fs.readFileSync(0,'utf8')",
      "const retry=prompt.includes('Correct the following')",
      "if(!prompt.includes('lower abdomen') || !prompt.includes('direct eye contact') || !prompt.includes('Shot size: waist-up') || (retry && !prompt.includes('trait=age')))process.exit(2)",
      "fs.writeFileSync(a[a.indexOf('-o')+1],retry?a[2]:a[1])",
    ].join("\n");
    const run = (reply:string) => generateBatch({models,count:1,director:"freedom",enhanced,theme:"На террасе",
      composition:{global:{framing:"waist_up"},scenes:[{}, {framing:"auto"}]},
      launcher:{command:process.execPath,args:["-e",script,"--",bad,reply]}});
    const [saved] = (await run(good)).plans;
    assert.equal(saved.artRequirements!.version,4);
    const loaded = validatePlan(JSON.parse(JSON.stringify(saved)), {models});
    const jobs = buildJobs(loaded,e.graph,"offline");
    for (const job of jobs) {
      const rules = sceneRules(loaded.artRequirements!,job.frame,loaded.frames[job.frame-1].intent);
      assert.equal(job.graph["90:75"].inputs.text,ANIMA_NEGATIVE);
      assert.equal(job.graph["90:77"].inputs.text,loaded.frames[job.frame-1].positive);
      job.graph["90:77"].inputs.text += ", pulling her dress";
      assert.throws(() => checkArtwork(job.graph,rules,{positive:loaded.frames[job.frame-1].positive}),/changed after validation/);
    }
    await assert.rejects(run(bad),/trait=age/);
    assert.equal(e.fake.submits.length,0);
  }
});
