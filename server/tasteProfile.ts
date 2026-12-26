import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { FIELDS } from "../src/comfy.ts";
import type { PromptPlan } from "../src/promptPlan.ts";
import { safeImagePath, type CollectionView } from "./collections.ts";
import { tasteReasons, type TasteReason } from "../src/tasteSignals.ts";

export interface TasteObservation {
  source: string;
  scene: string;
  date?: string;
  rating?: number;
  verdict?: "like" | "dislike";
  best?: boolean;
  publish?: boolean;
  reasons: readonly TasteReason[];
  note?: string;
  conceptId?: string;
  local?: { collection: string; image?: string; frame?: number; variant?: number };
  art?: { positive?: string; positiveSource?: "graph" | "plan"; brief?: string; concept?: string; shot?: string;
    model?: string; format?: string; composition?: unknown; resolution?: string; observed?: string[] };
}

export interface ExplicitTaste {
  id: string;
  text: string;
}

const legacyReasons: Partial<Record<string, TasteReason>> = {
  original_idea: "concept", weak_idea: "idea", beautiful_look: "face", face: "unappealingFace",
  great_outfit: "outfit", outfit: "badOutfit", natural_pose: "pose", awkward_pose: "dullPose",
  bad_angle: "badView", good_setting: "atmosphere", beautiful_lighting: "atmosphere",
  expressive_composition: "atmosphere", cluttered_scene: "details",
  anatomy: "anatomy", bad_hands: "anatomy", bad_legs: "anatomy", body_proportions: "anatomy",
};

export function libraryRatings(collections: CollectionView[]): TasteObservation[] {
  return collections.flatMap(c => {
    if (c.privateSource || c.generation?.customCollection) return [];
    if (c.imageFeedbackError) throw new Error(c.imageFeedbackError);
    const rows: TasteObservation[] = [];
    if (c.feedback && (c.feedback.rating !== null || c.feedback.note || c.feedback.tags.length)) {
      rows.push({ source: c.id, scene: "collection", date: c.feedback.updatedAt,
        rating: c.feedback.rating ?? undefined, note: c.feedback.note, local: { collection: c.id }, reasons: [] });
    }
    for (const f of c.frames) {
      if (!f.image) continue;
      const best = c.selections[f.frame] === f.variant;
      const fb = c.imageFeedback[f.frame + "-" + f.variant];
      if (!fb && !best) continue;
      const reasons = new Set(fb?.reasons);
      for (const tag of fb?.tags ?? []) {
        const reason = legacyReasons[tag];
        if (reason) reasons.add(reason);
      }
      rows.push({ source: c.id, scene: String(f.frame), date: fb?.updatedAt || c.createdAt,
        rating: fb?.rating, verdict: fb?.verdict ?? undefined, best, publish: fb?.publish, reasons: [...reasons], note: fb?.note,
        local: { collection: c.id, image: f.image, frame: f.frame, variant: f.variant } });
    }
    return rows;
  });
}

export function graphPositive(graph: unknown): string | undefined {
  const node = (graph as Record<string, { class_type?: string; inputs?: Record<string, unknown> }> | null)?.[FIELDS.positive.node];
  const text = node?.inputs?.[FIELDS.positive.input];
  return node?.class_type === FIELDS.positive.cls && typeof text === "string" && text.trim() ? text : undefined;
}

export async function libraryTaste(collections: CollectionView[], dir: string,
  observations: ReadonlyMap<string, string[]> = new Map()): Promise<TasteObservation[]> {
  const rows = libraryRatings(collections);
  const byId = new Map(collections.map(c => [c.id, c]));
  const plans = new Map<string, PromptPlan | undefined>();
  for (const row of rows) {
    const c = byId.get(row.source)!;
    const local = row.local!;
    const f = c.frames.find(v => v.frame === local.frame && v.variant === local.variant);
    if (!plans.has(c.id)) {
      plans.set(c.id, await readFile(join(dir, c.id, "prompt-plan.json"), "utf8")
        .then(s => JSON.parse(s) as PromptPlan).catch(() => undefined));
    }
    const plan = plans.get(c.id);
    const planned = plan?.frames?.find(v => v.frame === local.frame);
    const imagePath = local.image && safeImagePath(dir, c.id, local.image);
    const sidecar = imagePath
      ? await readFile(imagePath.slice(0, -4) + ".json", "utf8")
        .then(s => JSON.parse(s)).catch(() => undefined) : undefined;
    const actual = graphPositive(sidecar?.history?.prompt?.[2]) ?? graphPositive(sidecar?.graph);
    const fallback = !f?.promptEdited && !f?.repair ? planned?.positive : undefined;
    if (planned?.positive) row.conceptId = planned.positive.trim().toLowerCase().replace(/\s+/g, " ");
    row.art = { positive: actual ?? fallback, positiveSource: actual ? "graph" : fallback ? "plan" : undefined,
      brief: c.generation?.theme ?? undefined, concept: [c.title, c.description, plan?.concept?.shared].filter(Boolean).join(" · "),
      shot: planned?.summary ?? f?.summary, model: f?.model, format: c.collectionFormat,
      composition: c.generation?.composition?.[local.frame ? local.frame - 1 : 0], resolution: c.generation?.resolutionProfile,
      observed: observations.get(c.id + "/" + local.frame + "-" + local.variant) };
  }
  return rows;
}

export function outcomes(row: TasteObservation) {
  // One artistic score and one separate practical decision. Correlated positive
  // controls support the same observation instead of adding independent votes.
  const rating = row.rating === undefined ? undefined : (row.rating - 3) / 2;
  const reaction = row.verdict === "like" ? 0.65 : row.verdict === "dislike" ? -0.65 : row.best ? 0.55 : undefined;
  const conflicting = rating !== undefined && reaction !== undefined && rating * reaction < 0;
  const artistic = conflicting ? rating * 0.5 : rating ?? reaction;
  const defect = row.reasons.some(v => tasteReasons[v][1] === "defect");
  const practical = row.publish === undefined ? undefined : row.publish ? 1 : -1;
  return { artistic, practical, conflicting, defect };
}

// Opposing signals within a scene cancel. A collection or experiment contributes
// at most one unit per reason, regardless of the number of images or variants.
const opposite: Partial<Record<TasteReason, TasteReason>> = {
  concept: "idea", idea: "concept", face: "unappealingFace", unappealingFace: "face",
  pose: "dullPose", dullPose: "pose", view: "badView", badView: "view",
  outfit: "badOutfit", badOutfit: "outfit",
};
const DAYS_365 = 365 * 86400_000;
export function tasteRecency(date: string | undefined, now: number) {
  const time = date ? Date.parse(date) : NaN;
  return Number.isFinite(time) ? 2 ** (-Math.max(0, now - time) / DAYS_365) : 0.6;
}

export function summarizeTaste(rows: readonly TasteObservation[], explicit: readonly ExplicitTaste[] = [],
  excluded: readonly TasteReason[] = [], now = Date.now()) {
  const axes = Object.entries(tasteReasons).flatMap(([key, [, axis, label, direction]]) => {
    const id = key as TasteReason;
    const other = opposite[id];
    const byScene = new Map<string, { source: string; support: number; counter: number }>();
    for (const row of rows) {
      const positive = row.reasons.includes(id);
      const negative = other && row.reasons.includes(other);
      if (!positive && !negative) continue;
      const identity = row.conceptId ?? JSON.stringify([row.source, row.scene]);
      const scene = byScene.get(identity) ?? { source: row.source, support: 0, counter: 0 };
      const weight = tasteRecency(row.date, now);
      if (positive) {
        const score = outcomes(row);
        const qualified = axis !== "defect" && direction > 0 && !score.defect;
        // A low overall score qualifies an aspect signal. It never flips it
        // to an aversion. Defective executions keep aspect feedback intact.
        const factor = qualified && score.artistic !== undefined && score.artistic < 0
          ? score.practical === 1 ? 0.7 : score.practical === -1 ? 0.3 : 0.45
          : qualified && score.practical === -1 ? 0.7 : 1;
        scene.support = Math.max(scene.support, weight * factor);
      }
      if (negative) scene.counter = Math.max(scene.counter, weight);
      byScene.set(identity, scene);
    }
    const supporting = [...byScene.values()].filter(s => s.support > 0 && !s.counter);
    const contradicting = [...byScene.values()].filter(s => s.counter > 0);
    if (!supporting.length && ![...byScene.values()].some(s => s.support > 0)) return [];
    function total(scenes: typeof supporting, field: "support" | "counter") {
      const sources = new Map<string, number>();
      for (const scene of scenes) sources.set(scene.source, Math.max(sources.get(scene.source) ?? 0, scene[field]));
      return { sources: sources.size, weight: [...sources.values()].reduce((a, b) => a + b, 0) };
    }
    const support = total(supporting, "support");
    const counter = total(contradicting, "counter");
    const contested = counter.weight > support.weight / 4;
    const confirmed = !contested && support.sources >= 2 && supporting.length >= 3 && support.weight >= 1.2;
    const probable = !contested && support.sources >= 2 && supporting.length >= 2 && support.weight >= 0.9;
    return [{ id, axis, label, direction, scenes: supporting.length, sources: support.sources, weight: support.weight,
      confidence: contested ? "mixed" : confirmed ? "confirmed" : probable ? "probable" : "limited", excluded: excluded.includes(id) }] as const;
  });
  const selected = axes.filter(a => a.confidence === "confirmed" && !a.excluded && a.axis !== "defect")
    .sort((a, b) => b.weight - a.weight).slice(0, 6);
  const items = [...explicit.map(v => "User-stated: " + v.text),
    ...selected.map(a => (a.direction > 0 ? "Favor when fitting: " : "Usually avoid: ") + a.label)];
  const text = items.length ? "Confirmed personal taste (advisory; explicit current request and format take priority). Use at concept level; vary the execution.\n"
    + items.map(v => "- " + v).join("\n") : "";
  return { axes, explicit, selected: selected.map(a => a.id), text,
    counts: { images: rows.filter(r => r.scene !== "collection").length, sources: new Set(rows.map(r => r.source)).size,
      rated: rows.filter(r => r.rating !== undefined).length, likes: rows.filter(r => r.verdict === "like").length,
      dislikes: rows.filter(r => r.verdict === "dislike").length, best: rows.filter(r => r.best).length,
      publish: rows.filter(r => r.publish === true).length, publishNo: rows.filter(r => r.publish === false).length,
      defects: rows.filter(r => r.reasons.some(v => tasteReasons[v][1] === "defect")).length } };
}
