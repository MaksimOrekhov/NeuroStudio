import { privateSource as privateMarker } from "./history.ts";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { selectedProfile, verifiedPremium, ExportError } from "./export.ts";
import { lstat, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { pngSize } from "../src/depthLibrary.ts";
import { desktopPublishingNotice, isLandscape } from "../src/resolution.ts";
import type { DraftPick, DraftView, PendingBest, Privacy } from "../src/releaseDraft.ts";
import { loadSelections, readCollection, safeImagePath } from "./collections.ts";

export const positive = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0;
export const validId = (id: unknown): id is string =>
  typeof id === "string" && /^[A-Za-z0-9._-]+$/.test(id) && !id.endsWith(".");

export class DraftError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

// Only an explicit origin or a complete, linked historical run can enable preselection.
// Check every matching run: a private marker takes precedence over public evidence.
export async function privacyOf(batches: string, id: string, meta: Record<string,unknown>): Promise<Privacy> {
  if (privateMarker(meta) || privateMarker(meta.generation as Record<string,unknown>)) return "private";
  let confirmed = meta.releasePrivacy === "public";
  const entries = await readdir(batches,{withFileTypes:true}).catch((e: NodeJS.ErrnoException) =>
    e.code === "ENOENT" ? [] : null);
  if (!entries) return "unknown";
  let uncertain = false;
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      const plan = JSON.parse(await readFile(join(batches,entry.name,"batch-plan.json"),"utf8"));
      if (!Array.isArray(plan?.collectionIds)) continue;
      const index = plan.collectionIds.indexOf(id);
      if (index < 0) continue;
      const linked = plan.plans?.[index];
      if (privateMarker(plan) || privateMarker(plan.generation) || privateMarker(linked)) return "private";
      if (plan.status === "done" && positive(plan.count) && plan.count === plan.collectionIds.length &&
          Array.isArray(plan.plans) && plan.plans.length === plan.count &&
          typeof meta.title === "string" && linked?.concept?.title === meta.title &&
          Array.isArray(linked.frames) && linked.frames.length) confirmed = true;
      else if (meta.releasePrivacy !== "public") uncertain = true;
    } catch {
      // An unreadable history cannot itself establish a public origin.
      continue;
    }
  }
  return confirmed && !uncertain ? "public" : "unknown";
}

type Option = DraftView["options"][number];
class SourceError extends DraftError {
  constructor(message:string, readonly reason:PendingBest["reason"]) { super(message); }
}

function checkOrientation(bytes: Buffer) {
  const [width,height] = pngSize(bytes) ?? [];
  if (isLandscape({width,height})) throw new DraftError(desktopPublishingNotice);
}

async function selectedPremium(dir:string,id:string,option:Option) {
  try {
    const profile = await selectedProfile(dir,id,option.image);
    if (profile !== option.profile) throw new DraftError("Выбор версии изменился. Откройте черновик заново.",409);
    if (profile) return await verifiedPremium(dir,id,option.image,profile);
  } catch (e) {
    if (e instanceof ExportError) throw new DraftError(e.message,409);
    throw e;
  }
}

async function selectedSource(dir: string, id: string, option: Option, expected?: string) {
  const path = safeImagePath(dir,id,option.image);
  if (!path || !(await lstat(path).catch(() => null))?.isFile())
    throw new SourceError("Файл отсутствует или недоступен.","missing");
  const version = await selectedPremium(dir,id,option);
  const bytes = version?.bytes ?? await readFile(path).catch(() => { throw new SourceError("Не удалось прочитать файл.","unavailable"); });
  const sha256 = version?.sha256 ?? createHash("sha256").update(bytes).digest("hex");
  // Only previously decoded bytes can take the fast path.
  checkOrientation(bytes);
  if (!version && sha256 !== expected) {
    try {
      const png = sharp(bytes, { failOn:"warning" });
      if ((await png.metadata()).format !== "png") throw new Error();
      await png.resize(1,1).raw().toBuffer();
    } catch { throw new SourceError("Изображение повреждено.","damaged"); }
  }
  return { bytes, pick: { frame:option.frame, variant:option.variant, sha256, ...(version && { premium:version.premium }) } };
}

export async function draftSources(dir: string, batches: string, id: string) {
  if (!validId(id)) throw new DraftError("Недопустимый идентификатор коллекции.");
  const folder = join(dir,id);
  const local = (await lstat(folder).catch(() => null))?.isDirectory() &&
    (await lstat(join(folder,"collection.json")).catch(() => null))?.isFile();
  const c = local ? await readCollection(dir,id) : null;
  const contentMode = c?.generation?.contentMode === "scenery" ? "scenery" : "character";
  if (isLandscape(c?.generation)) throw new DraftError(desktopPublishingNotice);
  const options: Option[] = [];
  for (const f of c?.frames ?? []) {
    if (!positive(f.frame) || !positive(f.variant) || !f.image || typeof f.image !== "string") continue;
    const path = safeImagePath(dir,id,f.image);
    if (!path) continue;
    const match = /^scene-(\d+)(?:-v(\d+))?\.png$/.exec(f.image);
    if (!match) continue;
    const [,scene,variant] = match;
    if (+scene !== f.frame || Number(variant ?? 1) !== f.variant) continue;
    const file = await lstat(path).catch(() => null);
    if (!file?.isFile()) continue;
    const profile = await selectedProfile(dir,id,f.image).catch(() => "invalid" as const);
    options.push({ frame:f.frame, variant:f.variant, image:f.image, stamp:file.ctimeMs, best:c!.selections[f.frame] === f.variant,
      ...(profile && {profile}) });
  }

  async function pick(frame: number, variant: number, expected?: string): Promise<DraftPick> {
    const option = options.find(o => o.frame === frame && o.variant === variant);
    if (!option) throw new SourceError("Файл отсутствует или вариант недоступен в исходной коллекции.","missing");
    try {
      return (await selectedSource(dir,id,option,expected)).pick;
    } catch (e) {
      if (e instanceof SourceError) throw new SourceError("Сцена " + frame + ". " + e.message,e.reason);
      throw e;
    }
  }

  async function currentPrivacy() {
    return privacyOf(batches,id,JSON.parse(await readFile(join(folder,"collection.json"),"utf8")));
  }

  async function initial() {
    if (!c || c.status !== "done") throw new DraftError("Выберите готовую коллекцию.");
    const privacy = await currentPrivacy();
    const manual = privacy !== "public";
    const pendingBest: PendingBest[] = [];
    const picks: DraftPick[] = [];
    if (!manual) {
      const best = await loadSelections(dir,id,c.frameCount).catch(() => {
        throw new DraftError("Не удалось прочитать Best. Проверьте selections.json в папке коллекции.");
      });
      const frames = new Set([...options.map(o => o.frame),...Object.keys(best).map(Number)]);
      for (const frame of [...frames].sort((a,b) => a-b)) {
        const variants = options.filter(o => o.frame === frame);
        const variant = best[frame] ?? (variants.length === 1 ? variants[0].variant : null);
        if (variant === null) continue;
        try { picks.push(await pick(frame,variant)); }
        catch (e) {
          if (!(e instanceof SourceError)) throw e;
          if (best[frame] !== undefined) pendingBest.push({frame,variant,reason:e.reason});
        }
      }
    }
    return { contentMode, privacy, manual, picks, pendingBest };
  }

  async function verify(picks: DraftPick[]) {
    const problems: DraftView["problems"] = {};
    for (const p of picks) {
      try {
        const current = await pick(p.frame,p.variant,p.sha256);
        if (!isDeepStrictEqual(p.premium,current.premium)) problems[p.frame] = "Изменилась версия Premium. Выберите кадр заново.";
        else if (p.sha256 !== current.sha256) problems[p.frame] = "Файл заменён. Нажмите на новый кадр, чтобы принять его.";
      } catch (e) {
        if (!(e instanceof DraftError)) throw e;
        problems[p.frame] = e.message;
      }
    }
    return problems;
  }

  async function selectedBytes(p: DraftPick) {
    const option = options.find(o => o.frame === p.frame && o.variant === p.variant);
    if (option) {
      const {bytes,pick} = await selectedSource(dir,id,option,p.sha256);
      if (pick.sha256 === p.sha256 && isDeepStrictEqual(pick.premium,p.premium)) return bytes;
    }
    throw new DraftError("Исходник изменился. Откройте черновик заново.",409);
  }
  return { options, currentPrivacy, initial, pick, verify, selectedBytes };
}
