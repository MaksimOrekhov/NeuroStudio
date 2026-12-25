import type { TasteCategory } from "../src/tasteAnalysis.ts";

// JavaScript's \b treats only ASCII letters as word characters. These
// boundaries include Cyrillic, combining marks, digits and identifier joins.
const word = String.raw`[\p{L}\p{M}\p{N}_]`;
const bounded = (pattern: string, flags = "iu") => new RegExp(
  String.raw`(?<!${word})(?:${pattern})(?!${word})`, flags,
);
const stems = (...roots: string[]) => String.raw`(?:${roots.join("|")})\p{L}*`;

export const normalizeComment = (text: string) => text.normalize("NFC").toLowerCase()
  .replace(/ё/g, "е").replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim();

const joiners = bounded("но|однако|хотя|зато|а|but|however|although|whereas|yet", "giu");
export function commentClauses(text?: string) {
  return normalizeComment(text ?? "")
    // Keep expressions of uncertainty attached to the dependent clause.
    .replace(/((?:не могу сказать|не уверен\p{L}*|не скажу|not sure|wouldn't say))\s*,\s*(?=что |that )/giu, "$1 ")
    .split(/[,;.!?:…]+/u)
    .flatMap(segment => segment.split(joiners)).map(segment => segment.trim()).filter(Boolean);
}

const liking = "(?:по)?нрав(?:ится|ятся|илось|илась|ились|ился|иться)";
const russianOpinion = liking + "|" + stems("любл", "любят", "любим", "любил", "любишь", "любит",
  "удач", "хоч", "рад", "красив", "естествен", "выразительн", "интересн", "приятн") + "|подош(?:ел|ла|ло|ли)|подход(?:ит|ят|ил[аио]?|ить)";
const russianModifiers = "(?:(?:очень|совсем|слишком|особо|особенно|сильно|прямо|так уж)\\s+){0,2}";
const negative = bounded([
  String.raw`не\s+${russianModifiers}(?:${russianOpinion}|по\s+душе|то|получилось)`,
  stems("неудач", "неприят", "неинтерес", "скуч", "безвкус", "отталкива"), "слишком\\s+сложн\\p{L}*",
  String.raw`(?:do\s+not|don't|did\s+not|didn't|does\s+not|doesn't|not)\s+(?:(?:really|quite|particularly|very|a)\s+){0,2}(?:like|love|prefer|enjoy|appealing|beautiful|good|suitable|a\s+fan|fan)`,
  "dislike(?:s|d)?|hate(?:s|d)?|boring|unappealing|unpleasant|too much|too complex",
].join("|"), "giu");
const positive = bounded([
  liking,
  stems("любл", "любим", "любят", "любил", "любит", "любишь", "выразительн",
    "удач", "красив", "предпочита", "отличн", "прекрасн", "естествен", "суперсклас", "шикарн", "чудесн"),
  "супер|классн\\p{L}*|love(?:s|d)?|like(?:s|d)?|prefer(?:s|red)?|enjoy(?:s|ed)?|beautiful|appealing|excellent|great",
].join("|"));
const hedge = bounded("не (?:не|то чтобы|могу сказать|уверен\\p{L}*|знаю)|вряд ли|not sure|not necessarily|wouldn'?t say");

export type CommentPolarity = "positive" | "negative" | "mixed" | "unclear";
function clausePolarity(clause: string): CommentPolarity {
  if (hedge.test(clause)) return "unclear";
  let opposed = false;
  const unnegated = clause.replace(negative, () => { opposed = true; return " "; });
  const praised = positive.test(unnegated);
  return opposed ? praised ? "mixed" : "negative" : praised ? "positive" : "unclear";
}

const directDefect = bounded([
  stems("пронза", "деформ"),
  "визуальн\\p{L}*\\s+артефакт\\p{L}*|(?:render|visual)\\s+artifacts?",
  "сквозь\\s+(?:тел|торс|рук|ног|кист)\\p{L}*",
  String.raw`лишн\p{L}*\s+(?:рук|конечност|пальц|ног)\p{L}*`,
  String.raw`(?:четыре|шесть|семь|[467])\s+пальц\p{L}*`,
  "плохо\\s+получа[ею]тс[яь]|неправильно\\s+получа[ею]тс[яь]|плох\\p{L}*\\s+исполнен\\p{L}*|исполнен\\p{L}*\\s+плох\\p{L}*",
  "deform(?:ed|ity)?|extra fingers|bad hands|malformed",
].join("|"));
const renderSubject = bounded([
  stems("анатом", "пальц", "перчатк", "предмет", "кист", "рук", "конечност", "ног", "сердеч", "отметк", "узор", "символ"),
  "цвет\\s+кож\\p{L}*|под\\s+глаз\\p{L}*|anatomy|skin color|fingers?|arms?|legs?|under[- ]eye|accessor(?:y|ies)",
].join("|"));
const renderProblem = bounded(stems("странн", "проблем", "плох", "бед", "ошиб", "дефект", "крив", "ломан", "неестествен")
  + "|не очень получилось|wrong|broken|unnatural");
const clearance = bounded(String.raw`(?:без|нет)\s+(?:каких[- ]либо\s+)?(?:(?:анатомическ|техническ|явн|заметн)\p{L}*\s+)?(?:дефект|ошиб|артефакт|проблем)\p{L}*|не (?:вижу|видно|заметил\p{L}*)\s+(?:дефект|ошиб|артефакт)\p{L}*|(?:без|нет)\s+лишн\p{L}*\s+(?:рук|конечност|пальц|ног)\p{L}*|no (?:rendering )?(?:defects?|artifacts?|errors?|extra fingers|extra limbs)`);
function clauseDefect(text: string) {
  return !clearance.test(text) && (directDefect.test(text)
    || (renderSubject.test(text) && (renderProblem.test(text) || clausePolarity(text) === "negative")));
}

export function classifyComment(text?: string) {
  const clauses = commentClauses(text);
  const polarities = clauses.map(clausePolarity);
  const positive = polarities.some(p => p === "positive" || p === "mixed");
  const negative = polarities.some(p => p === "negative" || p === "mixed");
  return { positive, negative, defect: clauses.some(clauseDefect),
    polarity: positive ? negative ? "mixed" : "positive" : negative ? "negative" : "unclear" };
}

const cues: Partial<Record<TasteCategory, RegExp>> = Object.fromEntries(Object.entries({
  concept: stems("концеп", "сюжет", "идея", "идеи", "идею", "идее", "идеей", "сцен") + "|idea|concept|story|scene",
  appearance: stems("внешн", "героин", "девуш", "типаж") + "|appearance|character design|heroine",
  expression: stems("выражен", "взгляд", "улыб") + "|expression|gaze|smile",
  figure: stems("фигур", "пропорц", "силуэт") + "|figure|proportions|silhouette",
  hair: stems("волос", "причес") + "|hair|hairstyle",
  outfit: stems("одежд", "наряд", "плать", "ткан") + "|outfit|fabric|dress",
  pose: stems("поза", "позы", "позу", "позе", "позой", "жест") + "|pose|gesture",
  angle: stems("ракурс") + "|точк\\p{L}*\\s+съем\\p{L}*|angle|viewpoint",
  scale: "крупн\\p{L}*\\s+план\\p{L}*|по\\s+пояс|" + stems("портрет") + "|framing|close[- ]up|full[- ]body|portrait",
  composition: stems("композиц", "кадрир") + "|composition|layout",
  background: "фон(?:а|е|ом|ы|ов|ам|ами|ах)?|" + stems("окружен") + "|background|setting",
  lighting: stems("освещ") + "|свет(?:а|е|у|ом)?|lighting|light",
  palette: stems("палитр") + "|цвет(?:а|е|у|ом)?(?!\\s+(?:волос|кож\\p{L}*))|palette|color",
  mood: stems("настроен", "атмосфер") + "|mood|atmosphere",
  objects: stems("предмет", "реквизит", "объект") + "|object|prop",
  details: stems("детал", "аксессуар", "узор") + "|detail|pattern",
}).map(([category, pattern]) => [category, bounded(pattern)]));

function matchesAspect(clause: string, category: TasteCategory) {
  if (!cues[category]?.test(clause)) return false;
  // With several aspect cues in one clause the predicate's target is often
  // ambiguous ("фон этой героини"). Do not guess its grammatical attachment.
  return Object.values(cues).filter(pattern => pattern.test(clause)).length === 1;
}

export function hasAspectOpinion(text: string, category: TasteCategory, polarity: "positive" | "negative") {
  return commentClauses(text).some(clause => matchesAspect(clause, category)
    && clausePolarity(clause) === polarity && !clauseDefect(clause));
}

export function containsCommentPhrase(text: string, phrase: string) {
  const exact = normalizeComment(phrase).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return !!exact && bounded(exact).test(normalizeComment(text));
}

export function hasQuotedOpinion(note: string, quote: string, term: string, category: TasteCategory,
  polarity: "positive" | "negative", artistic: boolean) {
  return commentClauses(quote).some(quoted =>
    containsCommentPhrase(quoted, term) && clausePolarity(quoted) === polarity
    && commentClauses(note).some(source =>
      containsCommentPhrase(source, quoted) && clausePolarity(source) === polarity
      && (!artistic || (!clauseDefect(source) && matchesAspect(source, category)))));
}
