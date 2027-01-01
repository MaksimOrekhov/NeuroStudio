import { lstat, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import type { PremiumSource } from "../src/releaseDraft.ts";
import { inspect, qualityEnabled, retryChoice, selection, verifiedRetryChoice } from "./premium.ts";
import { Readable } from "node:stream";
import yazl from "yazl";
import { chooseScenes, exportStatus, safeImagePath, type CollectionView } from "./collections.ts";

export class ExportError extends Error {
  constructor(
    message: string,
    readonly httpStatus: number,
  ) {
    super(message);
  }
  /** Stable code for API clients (src/errors.ts). */
  readonly code = "EXPORT_INCOMPLETE";
}

export async function selectedProfile(dir: string, id: string, file: string): Promise<PremiumSource["profile"] | undefined> {
  const choice = await selection(dir, id, file).catch(() => "invalid");
  if (choice === undefined || choice === "original" || choice === "reset") return;
  if (retryChoice(choice)) throw new ExportError("Публикация выбранного повтора недоступна. Скачайте его в Library.", 409);
  if (choice !== "gentle" && choice !== "balanced")
    throw new ExportError("Проверьте сохранённый выбор версии Premium.", 409);
  if (!qualityEnabled())
    throw new ExportError("Выбран Premium. Включите Premium и проверьте выбор версии в Library.", 409);
  return choice;
}

export async function verifiedPremium(dir: string, id: string, file: string, profile: PremiumSource["profile"]) {
  const { old, output, w, h, verifiedOutput } = await inspect(dir, id, file, profile).catch(() => {
    throw new ExportError("Не удалось подтвердить целостность выбранной версии Premium. Проверьте её в Library.", 409);
  });
  if (!verifiedOutput || !old?.result)
    throw new ExportError("Восстановите выбранную версию Premium в Library.", 409);
  const premium: PremiumSource = {
    profile, file, sourceSha256: old.sha, sourceWidth: w, sourceHeight: h,
    width: w * 2, height: h * 2, seed: Number(old.graph["90:76"].inputs.seed), model: "crimson-oath-v03",
  };
  return { path: output, bytes: verifiedOutput, sha256: old.result, premium };
}

type ExportFile = { name: string; path: string; sha256?: string };

/** Validate every selection before sending ZIP headers. Keep NS-007 filenames unchanged. */
export async function planExport(dir: string, c: CollectionView): Promise<ExportFile[]> {
  const st = exportStatus(c);
  if (!st.ready) throw new ExportError(st.message ?? "Export is not available", 409);
  const files: ExportFile[] = [];
  for (const choice of chooseScenes(c)) {
    const path = safeImagePath(dir, c.id, choice.image!);
    if (!path) throw new ExportError(`scene ${choice.frame}: invalid image path`, 409);
    try {
      if (!(await lstat(path)).isFile()) throw new Error("not a file");
    } catch {
      throw new ExportError(`scene ${choice.frame}: image file ${choice.image} is missing on disk`, 409);
    }
    const name = `scene-${String(choice.frame).padStart(2, "0")}.png`;
    const selected = await selection(dir, c.id, choice.image!).catch(e => { throw new ExportError(e.message, 409); });
    if (selected && retryChoice(selected)) {
      if (!qualityEnabled()) throw new ExportError("Включите просмотр выбранной версии в Library.",409);
      const version = await verifiedRetryChoice(dir, c.id, choice.image!, selected)
        .catch(e => { throw new ExportError(e.message, 409); });
      files.push({ name, path: version.path, sha256: version.sha256 });
      continue;
    }
    const profile = await selectedProfile(dir, c.id, choice.image!);
    if (profile) {
      const version = await verifiedPremium(dir, c.id, choice.image!, profile);
      files.push({ name, path: version.path, sha256: version.sha256 });
    } else if (selected === "original" || selected === "reset") {
      const file = await readFile(path);
      if (await selection(dir, c.id, choice.image!) !== selected)
        throw new ExportError("Выбранная версия изменилась во время экспорта.", 409);
      files.push({ name, path, sha256:createHash("sha256").update(file).digest("hex") });
    } else files.push({ name, path });
  }
  return files;
}

/** Stream original files. For Premium, pin one verified PNG at a time to prevent a late file swap. */
export function zipStream(files: ExportFile[]): Readable {
  const zip = new yazl.ZipFile();
  const stream = zip.outputStream as Readable;
  zip.on("error", err => stream.destroy(err));
  for (const f of files) {
    if (!f.sha256) zip.addFile(f.path, f.name, { compress: false });
    else zip.addReadStreamLazy(f.name, { compress: false }, callback => {
      readFile(f.path).then(data => {
        if (createHash("sha256").update(data).digest("hex") !== f.sha256)
          throw new ExportError("Выбранная версия изменилась во время экспорта.", 409);
        return Readable.from([data]);
      }).then(input => callback(null, input), err => callback(err, Readable.from([])));
    });
  }
  zip.end();
  return stream;
}
