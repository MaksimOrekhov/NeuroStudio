import { test } from "node:test";
import assert from "node:assert/strict";
import { prepareTasteAnalysis } from "../server/tasteAnalysisInput.ts";
import { validateTasteResult } from "../server/tasteAnalysisResult.ts";
import type { TasteObservation } from "../server/tasteProfile.ts";
import type { TasteCategory } from "../src/tasteAnalysis.ts";

const at = "2026-03-01T00:00:00Z";
type Example = [note: string, category: TasteCategory, subject: string, title: string];
const positive: Example[] = [
  ["Мне нравится платье.", "outfit", "платье", "Платье"],
  ["Мне нравится эта героиня.", "appearance", "героиня", "Героиня"],
  ["Мне нравится улыбка.", "expression", "улыбка", "Улыбка"],
  ["Мне очень нравится эта девушка.", "appearance", "девушка", "Девушка"],
  ["Мне понравился этот ракурс.", "angle", "ракурс", "Ракурс"],
  ["Мне нравится тёплый свет.", "lighting", "тёплый свет", "Тёплый свет"],
  ["Мне нравятся такие платья.", "outfit", "платья", "Платья"],
  ["Я люблю такие портреты.", "scale", "портреты", "Портреты"],
  ["Очень удачная композиция.", "composition", "композиция", "Композиция"],
  ["Красивое освещение.", "lighting", "освещение", "Освещение"],
  ["МНЕ  НРАВИТСЯ\nТЁПЛЫЙ СВЕТ!", "lighting", "тёплый свет", "Теплый свет"],
  ["I like the warm light.", "lighting", "warm light", "Тёплый свет"],
];
const negative: Example[] = [
  ["Мне не нравится улыбка.", "expression", "улыбка", "Улыбка"],
  ["Мне совершенно не нравится этот ракурс.", "angle", "ракурс", "Ракурс"],
  ["Не люблю такие платья.", "outfit", "платья", "Платья"],
  ["Мне не подошла композиция.", "composition", "композиция", "Композиция"],
  ["Неудачный ракурс.", "angle", "ракурс", "Ракурс"],
  ["Не хочу больше таких сцен.", "concept", "сцен", "Жанр подобных сцен"],
  ["Мне не нравится цвет волос.", "hair", "цвет волос", "Цвет волос"],
  ["Слишком сложный фон.", "background", "фон", "Фон"],
  ["МНЕ\nНЕ ОЧЕНЬ НРАВИТСЯ\tТЁПЛЫЙ СВЕТ.", "lighting", "тёплый свет", "Теплый свет"],
  ["Мне холодный свет — вовсе не по душе.", "lighting", "холодный свет", "Холодный свет"],
  ["I don’t really like the warm light.", "lighting", "warm light", "Тёплый свет"],
];
const observations = (count: number, patch: (i: number) => Partial<TasteObservation>): TasteObservation[] =>
  Array.from({length:count}, (_,i) => ({ source: "s"+(i+1), scene:"1", date:at, reasons:[], ...patch(i) }));
const rule = (category: TasteCategory, title: string, direction: "favor"|"caution", counter: unknown[] = []) => ({
  findings:[{id:"example", category, track:"artistic", ru:title, en:"Consider this visual direction when fitting.",
    direction, confidence:"confirmed", explanation:"Вывод из конкретных отзывов.", support:["W001","W002","W003"], counter}],
});
function oppose([note, category, term, title]: Example, direction: "favor"|"caution", source = note) {
  const support = direction==="favor" ? { rating:5 } : { rating:1, note:"Мне явно не нравится этот "+title+"." };
  const rows=observations(4, i=>i<3?support:{note:source});
  const response = rule(category,title,direction,[{ref:"W004",relation:"opposition",term,quote:note,explanation:"Цитата привязана к признаку."}]);
  if (/[a-z]/i.test(term)) response.findings[0].en = "Explore " + term + " when fitting.";
  return validateTasteResult(response,prepareTasteAnalysis(rows,[]),at)[0].finding;
}
for(const example of positive) {
  test("Положительная оценка поддерживает предпочтение: "+example[0],()=>{
    const [note,category,,title]=example;
    const rows=observations(3,()=>({note,publish:true}));
    const answer=validateTasteResult(rule(category,title,"favor"),prepareTasteAnalysis(rows,[]),at)[0].finding;
    assert.equal(answer.scenes,3);
    assert.equal(answer.confidence,"confirmed");
    assert.equal(oppose(example,"favor").counter.length,0);
  });
}
for(const example of negative) {
  test("Явное возражение привязано к признаку: "+example[0],()=>{
    const answer=oppose(example,"favor");
    assert.equal(answer.counter.length,1);
    assert.equal(answer.confidence,"mixed");
    assert.equal(oppose(example,"caution").counter.length,0);
  });
}
test("Похвала действительно противоречит неприязни к тому же свету",()=>{
  assert.equal(oppose(["Мне нравится тёплый свет.","lighting","тёплый свет","Тёплый свет"],"caution").counter.length,1);
});
test("Общая похвала сохраняется без изобретения оценки конкретной детали",()=>{
  const rows=observations(3,()=>({note:"Мне нравится абсолютно всё.",publish:true}));
  assert.equal(validateTasteResult(rule("appearance","Героиня","favor"),prepareTasteAnalysis(rows,[]),at)[0].finding.scenes,3);
  assert.equal(oppose(["Мне нравится абсолютно всё.","outfit","платье","Платье"],"favor").counter.length,0);
});
for (const [note,category,term,title] of [
  ["Мне нравится девушка, но не нравится фон.","appearance","девушка","Девушка"],
  ["Мне нравится платье, но не нравится поза.","outfit","платье","Платье"],
  ["Отличный свет, но неудачный ракурс.","lighting","свет","Свет"],
  ["Красивая девушка, но лишняя рука.","appearance","девушка","Девушка"],
  ["Мне нравится идея, но исполнение плохое.","concept","идея","Идея"],
  ["Не нравится анатомия, но сама концепция отличная.","concept","концепция","Концепция"],
] as Example[]) {
  test("Смешанный отзыв ограничен одной характеристикой: "+note,()=>{
    const rows=observations(3,()=>({note,rating:1,publish:false}));
    assert.equal(validateTasteResult(rule(category,title,"caution"),prepareTasteAnalysis(rows,[]),at)[0].finding.scenes,0);
    assert.equal(oppose([note,category,term,title],"favor").counter.length,0);
  });
}
test("Честное возражение к фону сохраняется даже при похвале героини",()=>{
  const note="Мне нравится девушка, но не нравится фон.";
  assert.equal(oppose(["не нравится фон","background","фон","Фон"],"favor",note).counter.length,1);
});
test("Обрезанная цитата не отбрасывает отрицание",()=>{
  const [note,category,term,title]=positive[3];
  assert.equal(oppose(["нравится тёплый свет",category,term,title],"caution","Мне не нравится тёплый свет.").counter.length,0);
  assert.equal(oppose([note,category,term,title],"favor").counter.length,0);
});
test("Фон не совпадает с фонарём и свет не совпадает со Светланой",()=>{
  assert.equal(oppose(["Не нравится фонарь.","background","фон","Фон"],"favor").counter.length,0);
  assert.equal(oppose(["Не нравится Светлана.","lighting","свет","Свет"],"favor").counter.length,0);
});
test("Пустые отзывы и совместимые альтернативы не создают противоречие",()=>{
  const data=prepareTasteAnalysis(observations(5,i=>i<3?{rating:5}:{note:i===3?"Мне нравится холодный свет.":""}),[]);
  const result=validateTasteResult(rule("lighting","Тёплый свет","favor",[
    {ref:"W004",relation:"alternative",quote:"",term:"",explanation:"Другой художественный выбор."},
    {ref:"W005",relation:"unclear",quote:"",term:"",explanation:"Автор ничего не отметил."},
  ]),data,at)[0].finding;
  assert.equal(result.confidence,"confirmed");
  assert.equal(result.counter.length,0);
  assert.equal(result.otherEvidence?.length,2);
});

test("Явное возражение к позе сохраняется, даже когда наряд понравился",()=>{
  const example:Example=["не нравится поза","pose","поза","Поза"];
  assert.equal(oppose(example,"favor","Мне нравится платье, но не нравится поза.").counter.length,1);
});
test("Неоднозначная область оценки не становится возражением",()=>{
  assert.equal(oppose(["Мне не нравится фон этой героини.","appearance","героини","Героини"],"favor").counter.length,0);
  assert.equal(oppose(["Мне нравится улыбка и не нравится фон.","expression","улыбка","Улыбка"],"favor").counter.length,0);
  assert.equal(oppose(["что мне нравится тёплый свет","lighting","тёплый свет","Тёплый свет"],"caution",
    "Я не уверен, что мне нравится тёплый свет.").counter.length,0);
});
test("Отрицание дефекта и похвала анатомии не подтверждают технический риск",()=>{
  const rows=observations(3,i=>({rating:5,publish:true,note:[
    "Красивая девушка, но лишняя рука.","Анатомия отличная.","Без лишних пальцев, мне нравится поза.",
  ][i]}));
  const spec=rule("risk","Проверка рук","caution");
  Object.assign(spec.findings[0],{track:"technical",en:"Check hands before selection."});
  const result=validateTasteResult(spec,prepareTasteAnalysis(rows,[]),at)[0].finding;
  assert.equal(result.scenes,1);
  assert.equal(result.confidence,"limited");
  const art=validateTasteResult(rule("appearance","Героиня","favor"),prepareTasteAnalysis(rows,[]),at)[0].finding;
  assert.equal(art.scenes,3);
  assert.equal(art.confidence,"confirmed");
});


test("Предмет сквозь тело остаётся дефектом даже без отдельного флага",()=>{
  const rows=observations(3,i=>({rating:5,note:[
    "Кий проходит сквозь тело.","Свет проходит сквозь туман.","Без анатомических ошибок, нравится поза.",
  ][i]}));
  const spec=rule("risk","Пересечения предметов","caution");
  Object.assign(spec.findings[0],{track:"technical",en:"Inspect prop intersections in the finished image."});
  assert.equal(validateTasteResult(spec,prepareTasteAnalysis(rows,[]),at)[0].finding.scenes,1);
});

test("Название предмета и существительное с похожим началом не становятся техническим или оценочным сигналом",()=>{
  const rows=observations(3,i=>({rating:5,note:[
    "Мне нравится древний артефакт на столе.","Красивое пересечение теней.","Замечены визуальные артефакты.",
  ][i]}));
  const spec=rule("risk","Артефакты","caution");
  Object.assign(spec.findings[0],{track:"technical",en:"Check the render for visual artifacts."});
  assert.equal(validateTasteResult(spec,prepareTasteAnalysis(rows,[]),at)[0].finding.scenes,1);
  assert.equal(oppose(["Это не подошва.","outfit","подошва","Подошва"],"favor").counter.length,0);
});
