import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, mkdir, readFile, readdir, statfs, unlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import sharp from "sharp";
import { formats, type Format, type Prepared } from "../src/desktopExport.ts";
import { writeAtomic } from "../src/persistence.ts";
import { desktopSourceCandidate, isLandscape } from "../src/resolution.ts";
import { readCollection, safeImagePath } from "./collections.ts";
import { selectedProfile } from "./export.ts";

const digest = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");
const weights = "f872d837d3c90ed2e05227bed711af5671a6fd1c9f7d7e91c911a61f155e99da";
const script = join(import.meta.dirname, "desktop_resize.py");
const localPython = "E:/Comfy-Desktop/ComfyUI-Installs/ComfyUI/ComfyUI/.venv/Scripts/python.exe";
const localModel = "E:/A1111/webui/models/RealESRGAN/RealESRGAN_x4plus_anime_6B.pth";

export class DesktopError extends Error {}

export async function requireDesktopOriginal(dir: string, id: string, file: string, generation: Parameters<typeof isLandscape>[0]) {
  const profile = await selectedProfile(dir, id, file).catch(e => { throw new DesktopError(e.message); });
  if (profile) throw new DesktopError(
    "Выбран Premium " + (profile === "gentle" ? "Gentle" : "Balanced") +
    ". Desktop Edition v1 допускает только нативный QHD. Скачайте Premium локально или выберите нативный оригинал 2560 × 1440."
  );
  if (!desktopSourceCandidate(generation))
    throw new DesktopError("Размер первого прохода не соответствует нативному QHD 2560 × 1440.");
}
const problems: Record<number, string> = {
  10: "Нет проверенных весов RealESRGAN_x4plus_anime_6B.",
  11: "GPU с CUDA недоступен.",
  12: "Недостаточно видеопамяти.",
  13: "Для масштабирования нужен RGB PNG.",
  15: "Другая обработка AI Enhanced ещё не завершена.",
};

export function workerError(code: number | null) {
  return new DesktopError(problems[code ?? -1] ||
    "Ошибка обработки. Проверьте локальный Python и установленные модули.");
}

function parameters(kind: Format) {
  const { width, height, method } = formats[kind];
  return { width, height, method, compression: 6, version: 1,
    ...(kind === "ai" ? { weights, precision: "float32", tile: 256, pad: 32 } : {}) };
}

export type Processor = (input: Buffer, params: ReturnType<typeof parameters>, signal: AbortSignal, cache: string) =>
  Promise<{ data: Buffer; peakRam?: number; peakVram?: number }>;

const resize: Processor = (input, params, signal, cache) => new Promise((ok, fail) => {
  const python = process.env.NS_DESKTOP_PYTHON || (existsSync(localPython) ? localPython : "python");
  const child = spawn(python, ["-B", script, JSON.stringify(params), process.env.NS_DESKTOP_MODEL || localModel, cache],
    { windowsHide: true, timeout: 600_000 });
  const chunks: Buffer[] = [];
  let info = "";
  const stop = () => child.kill();
  signal.addEventListener("abort", stop, { once: true });
  child.stdout.on("data", chunk => chunks.push(chunk));
  child.stderr.setEncoding("utf8").on("data", s => info += s);
  child.stdin.on("error", () => { /* early exit handled on close */ });
  child.on("error", () => fail(new DesktopError("Не удалось запустить локальный Python.")));
  child.on("close", code => {
    signal.removeEventListener("abort", stop);
    if (signal.aborted) return fail(signal.reason);
    if (code !== 0) return fail(workerError(code));
    let stats;
    try { stats = JSON.parse(info.trim().split("\n").at(-1)!); } catch { /* optional telemetry */ }
    ok({ data: Buffer.concat(chunks), peakRam: stats?.peakRam, peakVram: stats?.peakVram });
  });
  child.stdin.end(input);
});

async function validate(data: Buffer, kind: Format) {
  const { width, height } = formats[kind];
  try {
    const png = sharp(data, { limitInputPixels: width * height, failOn: "warning" });
    const m = await png.metadata();
    if (m.format === "png" && m.width === width && m.height === height && (m.pages ?? 1) === 1) {
      await png.stats();
      return;
    }
  } catch { /* invalid or truncated */ }
  throw new DesktopError("Нужен целый PNG " + width + " × " + height);
}

export class DesktopStore {
  readonly cache: string;
  private cleaned = false;
  constructor(readonly dir: string, private processImage: Processor = resize, private check = validate) {
    this.cache = join(dirname(resolve(dir)), "desktop-cache");
  }

  async load(id: string, file: string, kind: Format, signal: AbortSignal, expected?: string) {
    const start = performance.now();
    if (typeof file !== "string" || typeof kind !== "string") throw new DesktopError("Не указан формат или файл.");
    const path = safeImagePath(this.dir, id, file);
    if (!path || id === "." || id === ".." || !Object.hasOwn(formats, kind) ||
        !(await lstat(dirname(path))).isDirectory() || !(await lstat(path)).isFile())
      throw new DesktopError("Некорректная работа.");
    const c = await readCollection(this.dir, id);
    if (!c || !isLandscape(c.generation) || !c.frames.some(f => f.image === file))
      throw new DesktopError("Выберите работу Desktop.");
    await requireDesktopOriginal(this.dir, id, file, c.generation);
    const input = await readFile(path);
    const source = digest(input);
    if (expected !== undefined && expected !== source) throw new DesktopError("Оригинал изменился. Подготовьте файлы снова.");
    const params = parameters(kind);
    let data: Buffer = input;
    let cached = false;
    let stats: Pick<Prepared, "peakRam" | "peakVram"> = {};
    if (kind === "qhd") {
      await this.check(input, kind);
    } else {
      const key = digest(JSON.stringify({ source, params }));
      const entry = join(this.cache, key + ".bin");
      if (!this.cleaned) {
        await mkdir(this.cache, { recursive: true });
        if (!(await lstat(this.cache)).isDirectory()) throw new DesktopError("Проверьте папку кеша.");
        for (const name of await readdir(this.cache)) {
          if (!/^[a-f0-9]{64}\.bin\.[a-f0-9-]{36}\.tmp$/.test(name)) continue;
          const temp = join(this.cache, name);
          const info = await lstat(temp);
          if (info.isFile() && Date.now() - info.mtimeMs > 3600_000) await unlink(temp);
        }
        this.cleaned = true;
      }
      // One atomic unit: key + checksum + PNG. A hit never needs Python or CUDA.
      const bytes = await readFile(entry).catch(e => {
        if (e.code !== "ENOENT") throw e;
      });
      if (bytes && bytes.subarray(0,128).toString() === key + digest(bytes.subarray(128))) {
        data = bytes.subarray(128);
        cached = true;
      } else {
        if (expected !== undefined) throw new DesktopError("Кеш недоступен. Подготовьте файлы снова.");
        await this.check(input, "qhd");
        await mkdir(this.cache, { recursive: true });
        const disk = await statfs(this.cache);
        if (disk.bavail * disk.bsize < params.width * params.height * 4)
          throw new DesktopError("Недостаточно свободного места для экспорта.");
        signal.throwIfAborted();
        const result = await this.processImage(input, params, signal, this.cache);
        data = result.data;
        stats = { peakRam: result.peakRam, peakVram: result.peakVram };
        await this.check(data, kind);
        signal.throwIfAborted();
        if (digest(await readFile(path)) !== source) throw new DesktopError("Оригинал изменился во время обработки.");
        await requireDesktopOriginal(this.dir, id, file, c.generation);
        await writeAtomic(entry, Buffer.concat([Buffer.from(key + digest(data)), data]));
      }
    }
    const { width, height, method } = params;
    const media = { path: file.slice(0,-4) + "-" + kind + ".png", width, height, method,
      format: "png" as const, bytes: data.length, sha256: digest(data),
      ...(kind === "qhd" ? {} : { sourceSha256: source }) };
    const result: Prepared = { media, cached, ms: Math.round(performance.now()-start),
      ref: [file, kind, source].join(":"), ...stats };
    return { data, result };
  }
}
