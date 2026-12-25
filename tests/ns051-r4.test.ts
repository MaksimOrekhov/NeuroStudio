import { test } from "node:test";
import assert from "node:assert/strict";
import { acceptedTasteText } from "../server/tasteRefresh.ts";
import { prepareTasteAnalysis } from "../server/tasteAnalysisInput.ts";
import { validateTasteResult } from "../server/tasteAnalysisResult.ts";
import type { TasteFinding } from "../src/tasteAnalysis.ts";
import type { TasteObservation } from "../server/tasteProfile.ts";

const at = "2026-03-01T00:00:00Z";
function entry(overrides: Partial<TasteFinding> = {}): TasteFinding {
  return { id: "warm-portraits", category: "lighting", direction: "favor", confidence: "confirmed",
    ru: "Тёплый боковой свет", en: "Favor warm directional lighting in portrait scenes.",
    explanation: "Предпочтение подтверждается в нескольких сценах.",
    scenes: 3, support: [], counter: [], updatedAt: at, manual: false, pinned: false, excluded: false,
    status: "accepted", ...overrides };
}

test("R4 P1: legacy and pinned technical risks never enter the artistic block", () => {
  const technical = entry({ id: "hand-render", category: "risk", en: "Check finger count and hand anatomy before selection.", pinned: true });
  const legacyPaletteCheck = entry({ id: "palette-check", category: "palette", en: "Check skin color for unnatural casts." });
  const text = acceptedTasteText({ id: 1, at, findings: [entry(), technical, legacyPaletteCheck] }, []);
  assert.match(text, /warm directional lighting/);
  assert.doesNotMatch(text, /finger count|hand anatomy|Check skin color/);
});

function observation(i: number, patch: Partial<TasteObservation> = {}): TasteObservation {
  return { source: "s" + i, scene: "1", date: at, rating: 5, publish: true, reasons: [], ...patch };
}
function finding(overrides: object = {}) {
  const { id, category, direction, confidence, ru, en, explanation } = entry();
  return { findings: [{ id, category, direction, confidence, ru, en, explanation, support: ["W001", "W002", "W003"],
    counter: ["W004","W005"], ...overrides }] };
}
test("R4 P2: positive alternatives or an unmarked rejected composition do not count as contradictions", () => {
  const input = prepareTasteAnalysis(
    [observation(1),observation(2),observation(3),observation(4,{note:"Люблю холодный свет тоже"}),observation(5,{rating:1,publish:false})], []);
  const [result] = validateTasteResult(finding({ confidence: "mixed" }), input, at);
  assert.equal(result.finding.confidence, "probable");
  assert.deepEqual(result.finding.counter, []);
  assert.equal(result.finding.scenes, 3);
});


test("specific opposed views require a matching source quote and a supported separate scene", () => {
  const input = prepareTasteAnalysis([
    observation(1),observation(2),observation(3),
    observation(4,{note:"Тёплый боковой свет мне не нравится.",rating:3,publish:false}),
    observation(5,{note:"Тёплый боковой свет мне нравится, но на руке шесть пальцев.",rating:1,publish:false,reasons:["anatomy"]}),
  ], []);
  const [result] = validateTasteResult(finding({ track:"artistic", counter:[
    {ref:"W004",relation:"opposition",quote:"Тёплый боковой свет мне не нравится.",term:"тёплый боковой свет",explanation:"Прямое возражение к свету."},
    {ref:"W005",relation:"opposition",quote:"Тёплый боковой свет мне не нравится.",term:"тёплый боковой свет",explanation:"Не подтверждается исходным отзывом."},
  ] }),input,at);
  assert.equal(result.finding.confidence,"mixed");
  assert.deepEqual(result.finding.counter.map(c=>c.id),["W004"]);
  assert.deepEqual(result.finding.otherEvidence?.map(c=>c.assessment?.relation),["unclear"]);
});

test("R4 distinguishes better executions, alternative tastes, absence and unknown rejection", () => {
  const input = prepareTasteAnalysis([
    observation(1),observation(2),observation(3),
    observation(4,{note:"Люблю холодный свет тоже."}),
    observation(5,{rating:1,publish:false}),
    observation(6,{rating:1,publish:false,note:"Анатомический дефект руки.",reasons:["anatomy"]}),
  ], []);
  const [result] = validateTasteResult(finding({track:"artistic",counter:[
    {ref:"W004",relation:"alternative",quote:"",term:"",explanation:"Положительная работа с другим светом."},
    {ref:"W005",relation:"absent",quote:"",term:"",explanation:"Причина низкой оценки неизвестна."},
    {ref:"W006",relation:"defect",quote:"Анатомический дефект руки.",term:"",explanation:"Дефект не оценивает свет."},
  ]}),input,at);
  assert.equal(result.finding.confidence,"confirmed");
  assert.equal(result.finding.scenes,3);
  assert.deepEqual(result.finding.otherEvidence?.map(c=>c.assessment?.relation),["alternative","absent","defect"]);
  assert.equal(result.finding.counter.length,0);
  const low = prepareTasteAnalysis([1,2,3].map(i=>observation(i,{rating:1,publish:false})),[]);
  const [unsupported] = validateTasteResult(finding({track:"artistic",direction:"caution",counter:[]}),low,at);
  assert.equal(unsupported.finding.scenes,0);
  assert.equal(unsupported.finding.confidence,"limited");
});

test("multiple seeds and models of one concept are one scene, and old evidence loses weight", () => {
  const variants = [1,2,3].map(i=>observation(i,{conceptId:"one-concept"}));
  const [result] = validateTasteResult(finding({track:"artistic",counter:[]}),prepareTasteAnalysis(variants,[]),at);
  assert.equal(result.finding.scenes,1);
  assert.equal(result.finding.confidence,"limited");
  const old = [1,2,3].map(i=>observation(i,{date:"2020-03-01T00:00:00Z"}));
  assert.equal(validateTasteResult(finding({track:"artistic",counter:[]}),prepareTasteAnalysis(old,[]),at)[0].finding.confidence,"limited");
});

test("post-generation risks are kept apart even with a high rating; clean faces are still an artistic default", () => {
  const cases=[observation(1,{rating:5,publish:undefined,note:"Под глазами нарисовались какие-то странные отметки."})];
  const [risk] = validateTasteResult(finding({track:"technical",category:"details",direction:"caution",support:["W001"],counter:[],
    ru:"Проверять отметки под глазами",en:"Inspect the under-eye area for unintended marks."}),prepareTasteAnalysis(cases,[]),at);
  assert.equal(risk.finding.scenes,1);
  assert.equal(acceptedTasteText({id:1,at,findings:[{...risk.finding,pinned:true,manual:true,status:"accepted"}]},[]),"");
  const artistic=entry({id:"clear-face",ru:"Чистое лицо",en:"Favor clear facial features and natural expressions."});
  assert.match(acceptedTasteText({id:1,at,findings:[artistic]},[]),/clear facial features/);
});

test("only individually opted-in hypotheses and manually resolved conflicts enter context", () => {
  const hypothesis=entry({id:"local",confidence:"limited",en:"Try a low-angle portrait in an outdoor scene."});
  const conflict=entry({id:"conflict",confidence:"mixed",en:"Favor asymmetrical gestures when appropriate."});
  const pinned=entry({id:"technical",category:"risk",pinned:true,en:"Check finger count in every composition."});
  const profile={id:1,at,findings:[hypothesis,conflict,pinned]};
  assert.equal(acceptedTasteText(profile,[]),"");
  const text=acceptedTasteText({...profile,findings:[{...hypothesis,experiment:true},{...conflict,manual:true},pinned]},[]);
  assert.match(text,/Optional experiment: Try a low-angle/);
  assert.match(text,/User-directed: Favor asymmetrical/);
  assert.doesNotMatch(text,/finger count/);
  assert.match(text,/explicit brief and format first/);
});
