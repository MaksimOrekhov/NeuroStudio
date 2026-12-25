import { evidenceRelations, findingTrack, tasteCategories, type Confidence, type EvidenceRelation,
  type TasteCategory, type TasteCitation, type TasteFinding, type TasteProposal } from "../src/tasteAnalysis.ts";
import { tasteReasons } from "../src/tasteSignals.ts";
import { digest } from "./tasteEvidence.ts";
import { classifyComment, containsCommentPhrase, hasAspectOpinion, hasQuotedOpinion } from "./tasteComment.ts";
import { tasteRecency } from "./tasteProfile.ts";
import { safeTasteText, type prepareTasteAnalysis } from "./tasteAnalysisInput.ts";

const confidences = ["confirmed", "probable", "limited", "mixed"];
const counterFields = {
  ref: { type: "string" },
  relation: { type: "string", enum: Object.keys(evidenceRelations) },
  quote: { type: "string" },
  term: { type: "string" },
  explanation: { type: "string" },
};
const schemaFields = {
  id: { type: "string" },
  category: { type: "string", enum: Object.keys(tasteCategories) },
  track: { type: "string", enum: ["artistic", "technical"] },
  ru: { type: "string" }, en: { type: "string" }, explanation: { type: "string" },
  direction: { type: "string", enum: ["favor", "caution"] },
  confidence: { type: "string", enum: confidences },
  support: { type: "array", items: { type: "string" } },
  counter: { type: "array", items: {
    type: "object", additionalProperties: false, required: Object.keys(counterFields), properties: counterFields,
  } },
};
export const tasteAnalysisSchema = {
  type: "object", additionalProperties: false, required: ["findings"],
  properties: { findings: { type: "array", maxItems: 18, items: {
    type: "object", additionalProperties: false, required: Object.keys(schemaFields), properties: schemaFields,
  } } },
};

type Input = ReturnType<typeof prepareTasteAnalysis>;
type Citation = NonNullable<ReturnType<Input["citations"]["get"]>>;
const slug = /^[a-z][a-z0-9-]{0,62}$/;
const ambiguous = /^(?:favor |prefer |avoid )?(?:appealing concepts?|expressive faces?|expressive poses?|appealing outfits?|attractive outfits?|bad poses?)[.!]?$/i;
const bans = /\b(?:never|always|forbid|ban|must|do not|don't|under no circumstances)\b/i;

function allKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  const x = value as Record<string, unknown>;
  return !!x && typeof x === "object" && !Array.isArray(x)
    && Object.keys(x).length === keys.length && keys.every(k => Object.hasOwn(x, k));
}

export function preferenceCopy(input: { ru?: unknown; en?: unknown }) {
  const ru = safeTasteText(input.ru, 180, true);
  const en = safeTasteText(input.en, 200, true);
  if (!ru || !/[а-яё]/i.test(ru) || !en || /[а-яё]/i.test(en) || !/[a-z]{3}/i.test(en) || ambiguous.test(en) || bans.test(en)) {
    throw new Error("Нужны конкретная русская формулировка и компактное английское пожелание без жёстких запретов.");
  }
  return { ru, en };
}

// Counts independent scenes with qualifying feedback. An X decision is practical
// evidence, and global dislike alone cannot establish an artistic aversion.
function supports(c: Citation, f: Pick<TasteFinding, "direction" | "category" | "track" | "en">) {
  const note = c.note ?? "";
  if (findingTrack(f) === "technical") return c.outcome.defect || classifyComment(note).defect;
  const axes: Partial<Record<TasteCategory, string>> = { expression: "appearance", figure: "appearance", angle: "view",
    background: "composition", lighting: "composition", mood: "composition" };
  const relevant = c.reasons.some(r => {
    const [, axis, , sign] = tasteReasons[r];
    return axis === (axes[f.category] ?? f.category) && sign === (f.direction === "favor" ? 1 : -1);
  });
  const negative = hasAspectOpinion(note, f.category, "negative");
  if (f.direction === "favor") return relevant || hasAspectOpinion(note, f.category, "positive")
    || (!negative && ((c.outcome.artistic ?? 0) >= 0.5 || (c.publish === true && (c.outcome.artistic ?? 0) >= 0)));
  return relevant || negative;
}

function corroboratedOpposition(c: Citation, data: Record<string, unknown>, f: TasteFinding, quote?: string) {
  const term = safeTasteText(data.term, 80, true);
  if (!term || term.length < 3 || !quote || !c.note || !containsCommentPhrase(f.ru + " " + f.en, term)) return false;
  return hasQuotedOpinion(c.note, quote, term, f.category, f.direction === "favor" ? "negative" : "positive",
    findingTrack(f) === "artistic");
}

export function validateTasteResult(raw: unknown, input: Input, updatedAt: string) {
  if (!allKeys(raw, ["findings"]) || !Array.isArray(raw.findings) || raw.findings.length > 18) throw new Error("Некорректный ответ анализа");
  const ids = new Set<string>();
  const phrases = new Set<string>();
  return raw.findings.map(row => {
    const old = Boolean(allKeys(row, Object.keys(schemaFields).filter(k => k !== "track")));
    if ((!old && !allKeys(row, Object.keys(schemaFields))) || typeof row.id !== "string" || !slug.test(row.id) || ids.has(row.id)
      || typeof row.category !== "string" || !Object.hasOwn(tasteCategories, row.category)
      || (!old && row.track !== "artistic" && row.track !== "technical")
      || (row.direction !== "favor" && row.direction !== "caution") || typeof row.confidence !== "string" || !confidences.includes(row.confidence)
      || !Array.isArray(row.support) || !row.support.length || row.support.length > 50 || !Array.isArray(row.counter) || row.counter.length > 50) {
      throw new Error("Неполная или неизвестная рекомендация Codex");
    }
    const { ru, en } = preferenceCopy(row);
    const explanation = safeTasteText(row.explanation, 600, true);
    if (!explanation || !/[а-яё]/i.test(explanation)) throw new Error("Нет понятного объяснения вывода");
    const phrase = en.toLowerCase();
    if (phrases.has(phrase)) throw new Error("Дублирующаяся рекомендация");
    phrases.add(phrase);
    ids.add(row.id);
    function cite(ref: unknown) {
      const match = input.citations.get(typeof ref === "string" ? ref : "");
      if (!match) throw new Error("Рекомендация ссылается на работу вне набора анализа");
      return match;
    }
    const support = [...new Set(row.support)].map(cite);
    const finding: TasteFinding = { id: row.id, category: row.category as TasteCategory,
      track: row.track === "technical" ? "technical" : "artistic", ru, en, direction: row.direction, explanation,
      support, counter: [], otherEvidence: [], scenes: 0, confidence: "limited", updatedAt,
      status: "proposed", manual: false, pinned: false, excluded: false };
    finding.track = findingTrack(finding);
    const opposed = new Set<string>();
    const counterStamps: string[] = [];
    const otherStamps: string[] = [];
    const seen = new Set<string>();
    for (const data of row.counter) {
      if (old && typeof data === "string") {
        const c = cite(data);
        finding.otherEvidence!.push({ ...c, assessment: { relation: "unclear", explanation: "Прежняя ссылка без описания возражения." } });
        otherStamps.push(c.fingerprint);
        continue;
      }
      if (!allKeys(data, Object.keys(counterFields)) || typeof data.relation !== "string"
        || !Object.hasOwn(evidenceRelations, data.relation) || typeof data.quote !== "string" || typeof data.term !== "string") {
        throw new Error("Некорректный вид встречного свидетельства");
      }
      const c = cite(data.ref);
      if (seen.has(c.id)) throw new Error("Повторная ссылка на одну работу");
      seen.add(c.id);
      const note = safeTasteText(data.explanation, 300, true);
      if (!note) throw new Error("Нет основания встречного свидетельства");
      const quote = safeTasteText(data.quote, 180, true);
      let relation = data.relation as EvidenceRelation;
      if (relation === "opposition" && !corroboratedOpposition(c, data, finding, quote)) relation = "unclear";
      const verifiedQuote = quote && c.note && containsCommentPhrase(c.note, quote) ? quote : undefined;
      const item = { ...c, assessment: { relation, explanation: note, quote: verifiedQuote } };
      if (relation === "opposition") {
        if (support.some(s => s.id === c.id)) throw new Error("Одна работа указана за и против одного вывода");
        opposed.add(c.group);
        finding.counter.push(item);
        counterStamps.push(c.fingerprint);
      } else {
        finding.otherEvidence!.push(item);
        otherStamps.push(c.fingerprint + "/" + relation);
      }
    }
    const groups = new Map<string, number>();
    const sources = new Set<string>();
    for (const c of support.filter(c => !opposed.has(c.group) && supports(c, finding))) {
      groups.set(c.group, Math.max(groups.get(c.group) ?? 0, tasteRecency(c.date, Date.parse(updatedAt))));
      sources.add(c.source);
    }
    const scenes = groups.size;
    const weight = [...groups.values()].reduce((a, b) => a + b, 0);
    finding.scenes = scenes;
    const hasConflict = opposed.size > 0 && support.some(c => supports(c, finding)) && opposed.size * 3 >= scenes;
    const capacity = scenes >= 3 && sources.size >= 2 && weight >= 1.2 ? "confirmed"
      : scenes >= 2 && weight >= 0.9 ? "probable" : "limited";
    const requested = row.confidence === "mixed" ? "probable" : row.confidence as Confidence;
    finding.confidence = hasConflict ? "mixed" : strength[requested] <= strength[capacity] ? requested : capacity;
    const fingerprint = digest([finding.track, finding.category, finding.direction,
      support.map(v => v.fingerprint).sort(), counterStamps.sort(), otherStamps.sort()]);
    return { finding, fingerprint };
  });
}

const strength: Record<Confidence, number> = { confirmed: 3, probable: 2, limited: 1, mixed: 0 };
export function compareTaste(current: readonly TasteFinding[], candidates: ReturnType<typeof validateTasteResult>,
  rejected: Record<string, string>) {
  const proposals: TasteProposal[] = [];
  const fingerprints: Record<string, string> = {};
  const latest = new Map(current.map(f => [f.id, f]));
  for (const { finding, fingerprint } of candidates) {
    const before = latest.get(finding.id);
    const key = finding.category + "/" + finding.direction + "/" + finding.en.toLowerCase();
    latest.delete(finding.id);
    if (before?.pinned || before?.manual) {
      proposals.push({ id: before.id, kind: "unchanged", previous: before, finding: before });
      continue;
    }
    if (rejected[finding.id] === fingerprint || rejected[key] === fingerprint) continue;
    fingerprints[finding.id] = fingerprint;
    const after = { ...finding, excluded: before?.excluded ?? false };
    const same = before && findingTrack(before) === findingTrack(after) && before.ru === after.ru && before.en === after.en && before.category === after.category
      && before.direction === after.direction && before.confidence === after.confidence && before.scenes === after.scenes
      && digest(before.support) === digest(after.support) && digest(before.counter) === digest(after.counter)
      && digest(before.otherEvidence ?? []) === digest(after.otherEvidence ?? []);
    const kind = same ? "unchanged" : after.confidence === "mixed" ? "conflict" : !before ? "new"
      : strength[after.confidence] < strength[before.confidence] ? "weakened" : "changed";
    proposals.push({ id: after.id, kind, previous: before, finding: after });
  }
  for (const f of latest.values()) proposals.push({ id: f.id, kind: f.pinned || f.manual ? "unchanged" : "removed", previous: f });
  return { proposals, fingerprints };
}
