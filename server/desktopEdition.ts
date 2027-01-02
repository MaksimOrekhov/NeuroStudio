import { createHash } from "node:crypto";
import { readFile, lstat } from "node:fs/promises";
import { join } from "node:path";
import { provePremium, siteProof } from "./qhdProof.ts";
import { selection } from "./premium.ts";
import sharp from "sharp";
import {
  automaticVariant,
  frameKey,
  type DesktopDraft,
  type PixelProof,
  type DesktopChoice,
  type DesktopEdition,
  type DesktopReview,
  type DesktopWork,
} from "../src/desktopEdition.ts";
import type { DesktopFile, Format } from "../src/desktopExport.ts";
import { isLandscape } from "../src/resolution.ts";
import { loadSelections, readCollection, safeImagePath } from "./collections.ts";
import { DesktopError, requireDesktopOriginal, type DesktopStore } from "./desktopExport.ts";
import { validId, positive, privacyOf } from "./draftSources.ts";

export const digest = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");
function ensure(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new DesktopError(reason);
}

// Desktop Import validates editorial text separately from the file contract.
function publicText(text: string) {
  ensure(
    /^[A-Za-z0-9][A-Za-z0-9 .,!?'-]{0,299}$/.test(text) &&
      !/prompt|seed|workflow|comfyui|private|reward|patreon|credential|secret|password|token|bearer|api[ -]?key|github[ -]?pat|https?|localhost|www\.|\.\.|\d+\.\d+\.\d+\.\d+|[a-z0-9]{28}/i.test(
        text,
      ),
    "Заполните названия и Alt на английском, до 300 символов. Исключите ссылки и служебные данные.",
  );
  return text;
}

export function checkDraft(d: DesktopDraft) {
  const error = "Проверьте состав, обложку и параметры Desktop.";
  const text = (s: unknown) => typeof s === "string" && s.length <= 300;
  ensure(
    d &&
      typeof d.id === "string" &&
      /^[a-f0-9-]{36}$/.test(d.id) &&
      positive(d.revision) &&
      text(d.title) &&
      typeof d.description === "string" &&
      d.description.length <= 2000 &&
      Array.isArray(d.works) &&
      d.works.length <= 32,
    error,
  );
  const allowed = (item: object, names: string) =>
    Object.keys(item).every((k) => names.split(" ").includes(k));
  const state = (v: DesktopDraft["suggestions"]) =>
    v === undefined ||
    (v &&
      allowed(v, "key values vision note accepted fields") &&
      (v.fields === undefined ||
        (v.fields &&
          typeof v.fields === "object" &&
          !Array.isArray(v.fields) &&
          allowed(v.fields, "title description cover alt palette focus protectedAreas note") &&
          Object.values(v.fields).every(
            (f) =>
              f &&
              allowed(f, "source locked stale") &&
              ["local", "vision", "manual", "unknown"].includes(f.source) &&
              [f.locked, f.stale].every((x) => x === undefined || typeof x === "boolean"),
          ))) &&
      typeof v.key === "string" &&
      v.key.length <= 2200 &&
      v.values &&
      typeof v.values === "object" &&
      Object.values(v.values).every((x) => typeof x === "string" && x.length <= 8192) &&
      (v.note === undefined || (typeof v.note === "string" && v.note.length <= 2000)) &&
      (v.vision === undefined || typeof v.vision === "boolean") &&
      (v.accepted === undefined || typeof v.accepted === "boolean"));
  ensure(allowed(d, "id revision title description themes cover works suggestions") &&
    (d.themes === undefined || (Array.isArray(d.themes) && d.themes.every(text) && new Set(d.themes).size === d.themes.length)) && state(d.suggestions), error);
  const keys = new Set<string>();
  for (const w of d.works) {
    ensure(
      w &&
        validId(w.collection) &&
        positive(w.frame) &&
        text(w.manual) &&
        (w.version === undefined ||
          (text(w.version) && /^(?:original|(?:retry-[12]-)?(?:balanced|gentle))$/.test(w.version))) &&
        (w.approval === undefined || (text(w.approval) && /^[a-f0-9]{64}$/.test(w.approval))) &&
        text(w.title) &&
        text(w.alt) &&
        ["off", "ai", "classic"].includes(w.method) &&
        !keys.has(frameKey(w)),
      error,
    );
    ensure(
      state(w.suggestions) &&
        allowed(
          w,
          "suggestions collection frame manual version approval title alt method focus palette protectedAreas",
        ),
      error,
    );
    if (w.palette !== undefined)
      ensure(
        Array.isArray(w.palette) &&
          w.palette.length <= 8 &&
          w.palette.every((value) => typeof value === "string" && /^#[a-f0-9]{6}$/i.test(value)),
        error,
      );
    if (w.protectedAreas !== undefined)
      ensure(
        Array.isArray(w.protectedAreas) &&
          w.protectedAreas.length <= 64 &&
          w.protectedAreas.every(
            (a) =>
              a &&
              allowed(a, "x y width height") &&
              [a.x, a.y, a.width, a.height].every(Number.isFinite) &&
              a.width > 0 &&
              a.height > 0 &&
              a.x >= 0 &&
              a.y >= 0 &&
              a.x + a.width <= 1 &&
              a.y + a.height <= 1,
          ),
        error,
      );
    if (w.focus !== undefined)
      ensure(w.focus && [w.focus.x, w.focus.y].every((n) => Number.isFinite(n) && n >= 0 && n <= 1), error);
    keys.add(frameKey(w));
  }
  ensure(keys.size ? keys.has(d.cover) : d.cover === "", error);
}

export async function desktopFrame(dir: string, batches: string, w: DesktopChoice) {
  const folder = join(dir, w.collection);
  const invalid = "Выберите готовую работу Desktop из общедоступной коллекции.";
  ensure(
    validId(w.collection) &&
      (await lstat(folder)).isDirectory() &&
      (await lstat(join(folder, "collection.json"))).isFile(),
    invalid,
  );
  const c = await readCollection(dir, w.collection);
  ensure(
    c?.status === "done" &&
      isLandscape(c.generation) &&
      (!c.generation?.resolutionProfile || c.generation.resolutionProfile === "desktop"),
    invalid,
  );
  const meta = JSON.parse(await readFile(join(folder, "collection.json"), "utf8"));
  const privacy = await privacyOf(batches, w.collection, meta);
  ensure(!c.privateSource && privacy !== "private", "Частные заказы нельзя добавлять в Desktop-выпуск.");
  const options = c.frames.filter((f) => f.frame === w.frame && f.image);
  const best = await loadSelections(dir, w.collection, c.frameCount);
  const selected = w.manual
    ? options.find((o) => o.image === w.manual)
    : automaticVariant(options, best[w.frame]);
  const file = selected?.image;
  ensure(file && safeImagePath(dir, w.collection, file), "Вариант недоступен. Перевыберите работу.");
  ensure((await lstat(join(folder, file))).isFile(), invalid);

  const match = /^scene-(\d+)(?:-v(\d+))?\.png$/.exec(file);
  ensure(match && +match[1] === w.frame && Number(match[2] ?? 1) === selected.variant, invalid);
  const content = c.generation?.contentMode === "scenery" ? "scenery" : "character";
  return { file, content, privacy, variant: selected.variant, generation: c.generation } as const;
}

export async function desktopSource(dir: string, batches: string, w: DesktopChoice, auto = false) {
  const { generation, ...source } = await desktopFrame(dir, batches, w);
  const version = w.version || (auto ? await selection(dir, w.collection, source.file) : "original");
  if (!version || version === "original" || version === "reset") {
    await requireDesktopOriginal(dir, w.collection, source.file, generation);
    return { ...source, version: "original", premium: undefined, approval: undefined };
  }
  ensure(w.method === "off", "Для Premium QHD отключите 4K.");
  const premium = await provePremium(dir, w.collection, source.file, version).catch(() => {
    throw new DesktopError("Не удалось подтвердить происхождение Premium QHD. Проверьте выбранную версию.");
  });
  const approval = digest(JSON.stringify([w.collection, w.frame, source.file, version, premium.proof]));
  return { ...source, version, premium, approval };
}

// Keep the original compressed pixels. Metadata never enters the public copy.
// A changed digest is explicitly reported and is not proof of a byte-original QHD.
export function stripPrivateChunks(data: Buffer) {
  const invalid = "Небезопасный или повреждённый PNG.";
  ensure(data.subarray(0, 8).toString("hex") === "89504e470d0a1a0a", invalid);
  const parts = [data.subarray(0, 8)];
  for (let i = 8; i + 12 <= data.length;) {
    const end = i + 12 + data.readUInt32BE(i);
    const kind = data.toString("latin1", i + 4, i + 8);
    ensure(end <= data.length && !["acTL", "fcTL", "fdAT"].includes(kind), invalid);
    if (["IHDR", "PLTE", "tRNS", "IDAT", "IEND"].includes(kind)) parts.push(data.subarray(i, end));
    if (kind === "IEND") {
      ensure(end === data.length && end === i + 12, invalid);
      return Buffer.concat(parts);
    }
    i = end;
  }
  throw new DesktopError(invalid);
}

async function pixels(data: Buffer, width: number, height: number) {
  const image = sharp(data, { limitInputPixels: width * height, failOn: "warning" });
  const m = await image.metadata();
  ensure(
    m.format === "png" &&
      m.width === width &&
      m.height === height &&
      (m.pages ?? 1) === 1 &&
      (m.orientation ?? 1) === 1,
    "Неверные размеры или ориентация PNG.",
  );
  return image.raw().toBuffer();
}

export async function proveQhd(original: Buffer, cleaned: Buffer): Promise<PixelProof> {
  // This is a QHD provenance constraint, independent from generic metadata stripping.
  for (let i = 8; i + 12 <= original.length; i += original.readUInt32BE(i) + 12) {
    const kind = original.toString("latin1", i + 4, i + 8);
    if (kind === "gAMA")
      ensure(
        original.readUInt32BE(i) === 4 && original.readUInt32BE(i + 8) === 45455,
        "Нестандартная гамма PNG.",
      );
    ensure(!["cICP", "iCCP", "mDCv", "cLLi"].includes(kind), "Неоднозначный цветовой профиль PNG.");
  }
  const decode = async (data: Buffer) => {
    const png = sharp(data, { limitInputPixels: 2560 * 1440, failOn: "warning", ignoreIcc: true });
    const m = await png.metadata();
    ensure(
      m.format === "png" &&
        m.width === 2560 &&
        m.height === 1440 &&
        (m.pages ?? 1) === 1 &&
        data[24] === 8 &&
        [2, 6].includes(data[25]) &&
        !m.hasProfile &&
        (m.orientation ?? 1) === 1,
      "Для QHD нужен PNG RGB8 или RGBA8 без поворота и неоднозначного профиля.",
    );
    return png.ensureAlpha().raw({ depth: "uchar" }).toBuffer();
  };
  const rgba = await decode(original);
  ensure(rgba.length === 14745600 && rgba.equals(await decode(cleaned)), "Очистка изменила пиксели QHD.");
  return {
    profile: "cleaned-qhd-v1",
    identical: true,
    rgbaBytes: rgba.length,
    publicSha256: digest(cleaned),
    decoder: "sharp " + sharp.versions.sharp + " / libvips " + sharp.versions.vips,
  };
}

export type Package = Pick<DesktopReview, "sources" | "edition"> & {
  files: Map<string, Buffer>;
  editorial?: Pick<DesktopDraft, "description" | "themes">;
};

// The CLI that prepares this package determines the public projection.
export function projectRelease(p: Package, available?: string[]) {
  const release = p.edition.release;
  delete release.description;
  delete release.themes;
  if (!available || !p.editorial) return;
  const {description, themes = []} = p.editorial;
  if (description.trim()) release.description = publicText(description.trim());
  ensure(themes.every(t => available.includes(t)) && new Set(themes).size === themes.length,
    "Обновите подключение и заново выберите темы Desktop.");
  if (themes.length) release.themes = [...themes];
}

export async function prepareEdition(
  store: DesktopStore,
  batches: string,
  d: DesktopDraft,
  signal: AbortSignal,
  expected?: Pick<DesktopReview, "sources">,
): Promise<Package> {
  checkDraft(d);
  ensure(d.works.length, "Добавьте хотя бы одну работу.");
  publicText(d.title);
  for (const item of d.works) {
    publicText(item.title);
    publicText(item.alt);
  }
  const sources: DesktopReview["sources"] = [];
  const files = new Map<string, Buffer>();
  const works: DesktopWork[] = [];
  // Stable across edits and reordering. No Library names enter the public IDs.
  const id = "desktop-" + d.id;
  const originals = new Set<string>();
  for (const [i, w] of d.works.entries()) {
    signal.throwIfAborted();
    const { file, content, privacy, variant, premium, approval } = await desktopSource(store.dir, batches, w);
    ensure(!premium || w.approval === approval, "Подтвердите выбранную версию Premium QHD.");
    const number = parseInt(digest(id + ":" + frameKey(w)).slice(0, 12), 16) + 1;
    const load = (kind: Format) => store.load(w.collection, file, kind, signal, expected?.sources[i]?.sha256);
    const input = premium ? { data: premium.bytes } : await load("qhd");
    const sha256 = digest(input.data);
    const add = async (
      bytes: Buffer,
      role: string,
      width: number,
      method: DesktopFile["method"],
      sourceSha256?: string,
    ): Promise<DesktopFile> => {
      const height = (width * 9) / 16;
      const data = stripPrivateChunks(bytes);
      const decoded = await pixels(data, width, height);
      if (!data.equals(bytes))
        ensure(decoded.equals(await pixels(bytes, width, height)), "Очистка изменила пиксели.");
      const path = number + "-" + role + ".png";
      files.set(path, data);
      return {
        path,
        width,
        height,
        bytes: data.length,
        format: "png",
        sha256: digest(data),
        method,
        ...(sourceSha256 ? { sourceSha256 } : {}),
      };
    };
    const qhd = await add(input.data, "qhd", 2560, premium ? "diffusion-premium" : "original");
    ensure(!originals.has(qhd.sha256), "Одна работа добавлена дважды.");
    originals.add(qhd.sha256);
    const proof = await proveQhd(input.data, files.get(qhd.path)!);
    sources.push({ proof, file, sha256, cleaned: qhd.sha256 !== sha256, privacy, variant });
    const resize = async (role: string, width: number) =>
      add(
        await sharp(input.data).resize({ width, kernel: "lanczos3" }).png().toBuffer(),
        role,
        width,
        "lanczos3",
        qhd.sha256,
      );
    const derivative = async (kind: Exclude<Format, "qhd">) => {
      const {
        data,
        result: { media },
      } = await load(kind);
      ensure(
        media.sourceSha256 === sha256 && digest(data) === media.sha256,
        "Исходник или производный файл изменился.",
      );
      return add(data, kind === "fullHd" ? kind : "uhd", media.width, media.method, qhd.sha256);
    };
    const {
      dominant: { r, g, b },
    } = await sharp(input.data).stats();
    const palette = w.palette?.length
      ? [...new Set(w.palette)]
      : ["#" + [r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("")];
    works.push({
      orientation: "desktop",
      id: number,
      slug: "desktop-" + number,
      title: w.title,
      alt: w.alt,
      content,
      ...(premium ? { proof: await siteProof(premium.proof, files.get(qhd.path)!) } : {}),
      ...(w.focus ? { focus: { x: w.focus.x, y: w.focus.y } } : {}),
      palette,
      ...(w.protectedAreas?.length ? { protectedAreas: w.protectedAreas } : {}),
      thumb: await resize("thumb", 480),
      preview: await resize("preview", 1280),
      downloads: {
        qhd,
        fullHd: premium ? await resize("fullHd", 1920) : await derivative("fullHd"),
        ...(w.method === "off" ? {} : { uhd: await derivative(w.method) }),
      },
    });
  }
  const members = works.map((w) => w.id);
  ensure(new Set(members).size === members.length, "Конфликт идентификаторов работ.");
  const cover = members[d.works.findIndex((w) => frameKey(w) === d.cover)];
  return {
    sources,
    files,
    editorial: {description:d.description, themes:d.themes},
    edition: {
      orientation: "desktop",
      version: works.some((w) => w.proof) ? 2 : 1,
      release: { id, slug: id, title: d.title, cover, members },
      works,
    },
  };
}
