import type { Evidence, Finding } from "./tasteEvidence.ts";
import { digest } from "./tasteEvidence.ts";

// Offline mode reports only the meaning of tags. A note remains a quote for
// review, never an instruction or an automatically inferred preference.
const signals = [
  ["appearance", "Пользователь отмечает привлекательность героини.", "beautiful_look beautiful_heroine"],
  ["wardrobe", "Отдельно отмечены удачные наряды.", "great_outfit"],
  ["composition", "Пользователь отмечает выразительную композицию.", "good_composition expressive_composition"],
  ["light", "Отмечено красивое освещение.", "beautiful_lighting"],
  ["original", "Отмечены оригинальные идеи.", "original_idea original_concept"],
  ["pose", "Отмечена естественность поз.", "natural_pose"],
  ["setting", "Отмечен удачный фон.", "good_setting"],
  ["identity", "В отзывах о коллекциях отмечена потеря сходства героини.", "inconsistent_heroine"],
  ["repetition", "В отзывах встречается усталость от повторения образов и композиций.", "repetitive_look repetitive_composition", "fatigue"],
  ["anatomy", "Есть замечания к анатомии отдельных результатов.", "bad_anatomy anatomy bad_hands bad_legs body_proportions", "defect"],
  ["render", "Есть замечания к лицу или наряду отдельных результатов.", "face poor_outfit outfit", "defect"],
  ["position", "Встречаются замечания к позе и ракурсу.", "awkward_pose bad_angle", "defect"],
  ["layout", "Есть замечания к композиции и расположению героини.", "composition poor_subject_placement bad_crop", "defect"],
  ["idea", "Встречается критика идеи или соответствия замыслу.", "weak_idea weak_concept concept_mismatch", "defect"],
  ["background", "Есть замечания к окружению или свету.", "dull_setting cluttered_scene lighting", "defect"],
] as const;

export function localFindings(reasons: Evidence[]): Finding[] {
  const findings: Finding[] = [];
  for (const [key, text, tags, kind] of signals) {
    const support = reasons.flatMap((e, i) => e.tags.some(t => tags.split(" ").includes(t)) ? [i] : []);
    if (!support.length) continue;
    const repeated = new Set(support.map(i => reasons[i].collection)).size >= 2 && support.length >= 3;
    findings.push({ key: "tag-" + key, text, kind: kind ?? (repeated ? "pattern" : "hypothesis"), support, counter: [], model: "" });
  }
  const notes = new Map<string, number[]>();
  reasons.forEach((e, i) => {
    if (!e.note) return;
    const key = "note-" + digest([e.collection, e.frame, e.note]);
    const ids = notes.get(key) ?? [];
    ids.push(i);
    notes.set(key, ids);
  });
  for (const [key, support] of notes) {
    findings.push({ key, kind: "hypothesis", text: "Комментарий без автоматической интерпретации", support, counter: [], model: "" });
  }
  return findings;
}
