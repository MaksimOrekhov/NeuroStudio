import { parseResolutionProfile } from "../src/resolution.ts";
import { readFile } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { linkedBatches } from "../server/history.ts";
import { validateOutfits } from "../src/codex.ts";
import type { Generation } from "../src/collection.ts";
import { MAX_FRAMES } from "../src/imageModels.ts";
import { framePoseIds, loadPoseCatalog, type PoseSelection } from "../src/poses.ts";
import { FREE_POSE, PlanError, validatePlan, type PromptPlan, type ValidateOptions } from "../src/promptPlan.ts";

const replay = "Для точного повтора откройте исходную работу в Библиотеке.";
async function poseOffer(file: string, plan: PromptPlan) {
  const folder = dirname(file);
  const catalog = loadPoseCatalog();
  for await (const batch of linkedBatches(dirname(folder))) {
    const index = batch.collectionIds.indexOf(basename(folder));
    if (index < 0) continue;
    const source: PromptPlan | undefined = batch.plans?.[index];
    const offer: PoseSelection | undefined = batch.poseSelection;
    if (source?.concept?.title !== plan.concept.title || !Array.isArray(source?.frames)
      || source.frames.length !== plan.frames.length || !source.frames.every((f,i) => f.model === plan.frames[i].model)
      || offer?.mode !== "auto" || offer.catalogVersion !== catalog.version
      || !Array.isArray(offer.sample) || !Array.isArray(offer.frames) || offer.frames.length !== plan.frames.length
      || !offer.frames.every(ids => ids === null || Array.isArray(ids))) continue;
    const offered = catalog.poses.filter(p => offer.sample.includes(p.id));
    const compatible = framePoseIds(offered, batch.composition ?? [], plan.frames.length);
    return {
      catalogVersion: catalog.version,
      poseIds: offered.map(p => p.id),
      framePoseIds: offer.frames.map((ids,i) => ids === null ? compatible[i]
        : ids.filter(id => !compatible[i] || compatible[i]!.includes(id))),
    };
  }
  throw new PlanError("poseId требует исходного prompt-plan.json в папке коллекции, связанного batch-plan.json и совпадающей версии каталога. " + replay);
}

/** Restore only information present in validated plan fields or the linked run. */
export async function savedPlan(file: string) {
  const raw: PromptPlan = JSON.parse(await readFile(file,"utf8"));
  if (!Array.isArray(raw?.frames) || raw.frames.some(f => !f)) throw new PlanError("Missing frames. " + replay);
  const custom = raw.allocation !== undefined || raw.outfits !== undefined || raw.frames.some(f => f.outfitId !== undefined);
  const models = raw.frames.map(f => f.model);
  const opts: ValidateOptions = raw.concept?.titleRu
    ? { models, lightFreedom: raw.planningStyle === "light-freedom" } : { legacy:true };
  if (raw.artRequirements?.version === 4) opts.requireIntent = true;
  if (custom) {
    if (!opts.models || raw.collectionFormat !== "same-heroine" || !raw.allocation || !Array.isArray(raw.outfits)
        || raw.frames.some(f => f.outfitId === undefined || f.poseId !== undefined))
      throw new PlanError("Неполный план Custom. Нужны формат, распределение образов и назначения кадров. " + replay);
    validateOutfits(raw);
    opts.custom = true;
    opts.requireFrameProfiles = true;
  } else if (models.length > MAX_FRAMES) {
    throw new PlanError("Обычный план ограничен четырьмя кадрами. Нет подтверждённых назначений Custom. " + replay);
  }
  const offer = raw.frames.some(f => f.poseId !== undefined && f.poseId !== FREE_POSE)
    ? await poseOffer(file,raw) : undefined;
  if (raw.resolutionProfile !== undefined) parseResolutionProfile(raw.resolutionProfile);
  const plan = validatePlan(raw, { ...opts, ...offer, contentMode:raw.contentMode });
  const generation: Generation | undefined = custom || offer ? {
    theme:null, imageModels:{mode:"custom",models}, composition:null,
    ...(custom ? {customCollection:true} : {}),
    ...(offer ? {pose:{mode:"auto",catalogVersion:offer.catalogVersion}} : {}),
  } : undefined;
  return { plan, generation };
}
