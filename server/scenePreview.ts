import { AUTO, COMPOSITION_FIELDS, fieldChoice, INHERIT, type Composition } from "../src/composition.ts";
import type { Decision, FrameRules } from "../src/sceneRules.ts";
import type { GenerationPreview, PreviewField, SceneNote } from "../src/generationPreview.ts";

function origin(decision?: Decision): PreviewField["source"] {
  const source = decision?.source;
  return source === "global.brief" || source === "scene.brief" || source === "global.field" || source === "scene.field"
    ? source : "default";
}

// Project only catalog ids and provenance. Never return the brief or the evidence.
export function describeScene(scene: FrameRules, model: string, form?: Composition): GenerationPreview["frames"][number] {
  const {frame,decisions,composition} = scene;
  const fields: PreviewField[] = [];
  for (const field of COMPOSITION_FIELDS) {
    const chosen = fieldChoice(form,frame-1,field);
    const auto = chosen.source === "scene.field" && chosen.value === AUTO;
    const inherited = (form?.scenes?.[frame-1]?.[field] ?? INHERIT) === INHERIT;
    const value = composition[field];
    const excluded = field === "framing" ? composition.excludedCrops : undefined;
    const original = form?.global?.[field];
    const overridden = original && original !== AUTO && original !== value ? original : undefined;
    if (!value && !excluded && !auto && !overridden) continue;
    const crop = decisions.crop;
    const useCrop = field === "framing" && (excluded || (value && crop?.value === value));
    const effective = useCrop ? crop : decisions[field];
    fields.push({ field, value, excluded, auto, inherited, overridden, source: origin(effective) });
  }
  const notes: SceneNote[] = [];
  const gaze = scene.contract.sceneDefault?.gaze;
  if (gaze) notes.push({ kind: gaze, source: origin(decisions.gaze) });
  const expression = decisions.expression?.value;
  if (expression === "smiles" || expression === "unsmiling") {
    notes.push({ kind: expression, source: origin(decisions.expression) });
  }
  const order = decisions.order?.value;
  if (order === "alternating" || order === "separate" || order === "continuous") {
    notes.push({ kind: order, source: origin(decisions.order) });
  }
  // Projected scopes may set castSpecified for persistence even when no cast was requested.
  if (origin(decisions.cast) !== "default") {
    notes.push({ kind: decisions.cast?.value === "pair" ? "pair" : "single", source: origin(decisions.cast) });
  }
  return { frame, model, fields, notes, conflict: !!scene.conflict };
}
