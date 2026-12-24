import { createHash } from "node:crypto";
import { lstat, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import type { DraftPick, DraftView } from "../src/releaseDraft.ts";
import { readCollection, safeImagePath } from "./collections.ts";

export const positive = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0;
export const validId = (id: unknown): id is string =>
  typeof id === "string" && /^[A-Za-z0-9._-]+$/.test(id) && !id.endsWith(".");

export class DraftError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

// Historical NS-045 orders only have a privacy marker in batch-plan.json.
async function manualOnly(batches: string, id: string) {
  const entries = await readdir(batches, { withFileTypes:true }).catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT") return [];
    throw e;
  });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      const plan = JSON.parse(await readFile(join(batches,entry.name,"batch-plan.json"),"utf8"));
      if (plan.collectionIds?.includes(id) && (plan.customCollection || plan.hasReference || plan.private)) return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") return true;
    }
  }
  return false;
}

type Option = DraftView["options"][number];

async function fingerprint(dir: string, id: string, option: Option, expected?: string) {
  const path = safeImagePath(dir,id,option.image);
  if (!path || !(await lstat(path).catch(() => null))?.isFile())
    throw new DraftError("Файл отсутствует или недоступен.");
  const bytes = await readFile(path).catch(() => { throw new DraftError("Не удалось прочитать файл."); });
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  // Only previously decoded bytes can take the fast path.
  if (sha256 !== expected) {
    try {
      const png = sharp(bytes, { failOn:"warning" });
      if ((await png.metadata()).format !== "png") throw new Error();
      await png.resize(1,1).raw().toBuffer();
    } catch { throw new DraftError("Изображение повреждено."); }
  }
  return sha256;
}

export async function draftSources(dir: string, batches: string, id: string) {
  if (!validId(id)) throw new DraftError("Недопустимый идентификатор коллекции.");
  const folder = join(dir,id);
  const local = (await lstat(folder).catch(() => null))?.isDirectory() &&
    (await lstat(join(folder,"collection.json")).catch(() => null))?.isFile();
  const c = local ? await readCollection(dir,id) : null;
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
    options.push({ frame:f.frame, variant:f.variant, image:f.image, stamp:file.ctimeMs, best:c!.selections[f.frame] === f.variant });
  }

  async function pick(frame: number, variant: number, expected?: string): Promise<DraftPick> {
    const option = options.find(o => o.frame === frame && o.variant === variant);
    if (!option) throw new DraftError("Файл отсутствует или вариант недоступен в исходной коллекции.");
    try {
      return { frame, variant, sha256:await fingerprint(dir,id,option,expected) };
    } catch (e) {
      if (e instanceof DraftError) throw new DraftError("Сцена " + frame + ". " + e.message);
      throw e;
    }
  }

  async function initial() {
    if (!c || c.status !== "done") throw new DraftError("Выберите готовую коллекцию.");
    const meta = JSON.parse(await readFile(join(folder,"collection.json"),"utf8"));
    const manual = Boolean(meta.private || meta.customCollection || meta.hasReference ||
      meta.generation?.customCollection || meta.generation?.hasReference || meta.generation?.private ||
      await manualOnly(batches,id));
    const picks: DraftPick[] = [];
    if (!manual) {
      for (const frame of new Set(options.map(o => o.frame))) {
        const variants = options.filter(o => o.frame === frame);
        const choice = variants.find(o => o.best) ?? (variants.length === 1 ? variants[0] : null);
        if (!choice) continue;
        try { picks.push(await pick(frame,choice.variant)); }
        catch (e) { if (!(e instanceof DraftError)) throw e; }
      }
    }
    return { manual, picks };
  }

  async function verify(picks: DraftPick[]) {
    const problems: DraftView["problems"] = {};
    for (const p of picks) {
      try {
        const current = await pick(p.frame,p.variant,p.sha256);
        if (p.sha256 !== current.sha256) problems[p.frame] = "Файл заменён. Нажмите на новый кадр, чтобы принять его.";
      } catch (e) {
        if (!(e instanceof DraftError)) throw e;
        problems[p.frame] = e.message;
      }
    }
    return problems;
  }

  return { options, initial, pick, verify };
}
