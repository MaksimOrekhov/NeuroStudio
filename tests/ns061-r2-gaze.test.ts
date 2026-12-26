import assert from "node:assert/strict";
import test from "node:test";
import { requirements } from "../src/artContract.ts";
import { buildJobs } from "../src/collection.ts";
import { loadWorkflow } from "../src/comfy.ts";
import { autoMix } from "../src/imageModels.ts";
import { validatePlan } from "../src/promptPlan.ts";
import { planV3 } from "./fixtures/strictPlan.ts";

const graph = await loadWorkflow("workflows/anima-crimson-oath.api.json");

function check(brief: string, gaze: string, expected: string, wrong: string[], pair = false) {
  const models = autoMix(1);
  const rules = requirements(brief,{count:1});
  assert.equal(requirements(brief).together,pair,brief);
  assert.equal(rules.together,pair,brief);
  assert.equal(rules.defaults?.[0].gaze,expected,brief);
  const raw = planV3("Gaze",models);
  const f = raw.frames[0];
  const base = "adult woman, 28 years old, chestnut bob, large breasts, natural proportions, arms folded, full body, ";
  const other = "adult woman, 31 years old, silver waves, ";
  const set = (direction:string, two:boolean) => {
    f.intent!.cast = two ? ["chestnut bob","silver waves"] : ["chestnut bob"];
    f.positive = base + (two ? other : "") + direction;
  };
  const validate = () => validatePlan(raw,{models,brief,requireIntent:true});
  set(gaze,pair);
  const [job] = buildJobs(validate(),graph,"offline");
  assert.equal(job.graph["90:77"].inputs.text,f.positive);
  const reject = (reason:RegExp) => {
    assert.throws(validate,reason,brief);
    assert.throws(() => buildJobs({...raw,artRequirements:rules},graph,"invalid"),reason,brief);
  };
  for (const bad of wrong) {
    set(bad,pair);
    reject(/gaze|eye contact/);
  }
  set(gaze,!pair);
  reject(/cast evidence|both adult women|one heroine/);
}

test("P2 gaze: locking eyes with a viewer does not introduce a second woman", () => {
  const bad = ["looking at each other","looking away","eyes closed","not locking eyes with the viewer"];
  check("A woman locking eyes with the viewer.","direct eye contact","direct",bad);
  for (const direction of ["locking eyes with the viewer","locks eyes with the viewer","lock eyes with the viewer",
    "her eyes meet the viewer's gaze","her eyes meet yours","locking eyes with you",
    "her eyes meet your gaze","eye contact with the viewer","direct eye contact"])
    check(direction,direction,"direct",bad);
  check("Зрительный контакт со зрителем","locking eyes with the viewer","direct",bad);
  check("Two women locking eyes with the viewer","direct eye contact","direct",bad,true);
});

test("P2 gaze: reciprocal targets and implicit exchanges still require two subjects", () => {
  const bad = ["locking eyes with the viewer","their eyes meet the viewer's gaze","direct eye contact","looking away",
    "eyes closed","not locking eyes with each other","looking at each other, locks eyes with the viewer"];
  for (const direction of ["locking eyes with each other","looking at each other","locking eyes with one another","eye contact with each other","lock eyes"])
    check("Two women " + direction,direction,"mutual",bad,true);
  check("Two women locking eyes with each other, not with the viewer","looking at each other, not locking eyes with the viewer","mutual",bad,true);
  check("Две женщины смотрят друг на друга","their eyes meet","mutual",bad,true);
});

test("P2 gaze: signed targets, closed eyes and averted gaze remain independent", () => {
  for (const brief of ["Not locking eyes with the viewer","She doesn't lock eyes with the viewer","No direct eye contact","Не смотрит на зрителя"])
    check(brief,"looking away","no-contact",["locks eyes with the viewer","direct eye contact"]);
  check("Two women not locking eyes with each other but looking at the viewer",
    "locks eyes with the viewer, not looking at each other","direct",["their eyes meet"],true);
  check("Not looking away","locks eyes with the viewer","direct",["looking away","direct eye contact, not locking eyes with the viewer"]);
  for (const brief of ["Two women not locking eyes with each other","Two women without mutual eye contact"])
    check(brief,"direct eye contact","direct",["looking at each other"],true);
  check("Закрытые глаза","eyes closed","closed",["locks eyes with the viewer","not closing her eyes"]);
  check("Looking away","looking away","away",["locking eyes with the viewer","not looking away","eyes closed"]);
});

test("P2 gaze: a local viewer target overrides mutual gaze without changing the existing pair", () => {
  const brief = "Two women looking at each other. Frame 2 — locking eyes with the viewer";
  const models = autoMix(2);
  const rules = requirements(brief,{count:2});
  assert.deepEqual(rules.defaults?.map(d=>d.gaze),["mutual","direct"]);
  assert.equal(rules.scenes?.[2].together,true);
  const p = planV3("Gaze",models);
  for (const f of p.frames) {
    f.intent!.cast.push("silver waves");
    f.positive = "adult woman, 28 years old, chestnut bob, adult woman, 31 years old, silver waves, large breasts, natural proportions, arms folded, full body, "
      + (f.frame===1 ? "looking at each other" : "locking eyes with the viewer");
  }
  const validate = () => validatePlan(p,{models,brief,requireIntent:true});
  const saved = validate();
  assert.equal(buildJobs(saved,graph,"offline").length,2);
  p.frames[1].positive = p.frames[1].positive.replace("locking eyes with the viewer","their eyes meet");
  assert.throws(validate,/frames\[1\].*eye contact/);
  assert.throws(() => buildJobs(saved,graph,"invalid"),/eye contact/);
});
