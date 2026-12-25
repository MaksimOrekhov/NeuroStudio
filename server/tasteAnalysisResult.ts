import { tasteCategories, type Confidence, type TasteCategory, type TasteFinding, type TasteProposal } from "../src/tasteAnalysis.ts";
import { digest } from "./tasteEvidence.ts";
import { safeTasteText, type prepareTasteAnalysis } from "./tasteAnalysisInput.ts";

const confidences = ["confirmed", "probable", "limited", "mixed"];
const schemaFields = {
  id: { type: "string" },
  category: { type: "string", enum: Object.keys(tasteCategories) },
  ru: { type: "string" }, en: { type: "string" }, explanation: { type: "string" },
  direction: { type: "string", enum: ["favor", "caution"] },
  confidence: { type: "string", enum: confidences },
  support: { type: "array", items: { type: "string" } },
  counter: { type: "array", items: { type: "string" } },
};
export const tasteAnalysisSchema = {
  type: "object", additionalProperties: false, required: ["findings"],
  properties: { findings: { type: "array", maxItems: 18, items: {
    type: "object", additionalProperties: false, required: Object.keys(schemaFields), properties: schemaFields,
  } } },
};

type Input = ReturnType<typeof prepareTasteAnalysis>;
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

export function validateTasteResult(raw: unknown, input: Input, updatedAt: string) {
  if (!allKeys(raw, ["findings"]) || !Array.isArray(raw.findings) || raw.findings.length > 18) throw new Error("Некорректный ответ анализа");
  const ids = new Set<string>();
  const phrases = new Set<string>();
  return raw.findings.map(row => {
    if (!allKeys(row, Object.keys(schemaFields)) || typeof row.id !== "string" || !slug.test(row.id) || ids.has(row.id)
      || typeof row.category !== "string" || !Object.hasOwn(tasteCategories, row.category)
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
    const cites = (refs: unknown[]) => [...new Set(refs)].map(ref => {
      const match = input.citations.get(typeof ref === "string" ? ref : "");
      if (!match) throw new Error("Рекомендация ссылается на работу вне набора анализа");
      return match;
    });
    if (row.counter.some(id => (row.support as unknown[]).includes(id))) throw new Error("Одна работа указана за и против одного вывода");
    const support = cites(row.support);
    const counter = cites(row.counter);
    const opposed = new Set(counter.map(c => c.group));
    const scenes = new Set(support.filter(c => !opposed.has(c.group)).map(c => c.group)).size;
    const sourceCount = new Set(support.map(c => c.source)).size;
    let confidence = row.confidence as Confidence;
    const competing = opposed.size > 0 && (opposed.size * 3 >= scenes || scenes === 0);
    if (competing) confidence = "mixed";
    else if (scenes < 2 && confidence !== "mixed") confidence = "limited";
    else if (confidence === "confirmed" && (scenes < 3 || sourceCount < 2)) confidence = "probable";
    const finding: TasteFinding = { id: row.id, category: row.category as TasteCategory,
      ru, en, direction: row.direction, explanation, support, counter, scenes, confidence, updatedAt,
      status: "proposed", manual: false, pinned: false, excluded: false };
    const fingerprint = digest([finding.category, finding.direction, support.map(v => v.fingerprint).sort(), counter.map(v => v.fingerprint).sort()]);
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
    const same = before && before.ru === after.ru && before.en === after.en && before.category === after.category
      && before.direction === after.direction && before.confidence === after.confidence && before.scenes === after.scenes
      && digest(before.support) === digest(after.support) && digest(before.counter) === digest(after.counter);
    const kind = same ? "unchanged" : after.confidence === "mixed" ? "conflict" : !before ? "new"
      : strength[after.confidence] < strength[before.confidence] ? "weakened" : "changed";
    proposals.push({ id: after.id, kind, previous: before, finding: after });
  }
  for (const f of latest.values()) proposals.push({ id: f.id, kind: f.pinned || f.manual ? "unchanged" : "removed", previous: f });
  return { proposals, fingerprints };
}
