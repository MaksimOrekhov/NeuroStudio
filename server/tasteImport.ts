import { createHash } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { writeAtomic } from "../src/persistence.ts";
import { graphPositive, summarizeTaste, type TasteObservation } from "./tasteProfile.ts";
import type { TasteReason } from "../src/tasteSignals.ts";

const configs = {
  "ns050": { filename: "after-midnight.json", width: 4, fields: { anatomy: "anatomy" } },
  "ns050b": { filename: "last-day-of-summer.json", width: 6, fields: { anatomy: "anatomy", skin: "skin", pose: "dullPose", props: "objects" } },
  "ns050c": { filename: "four-portraits.json", width: 6, fields: { anatomy: "anatomy", face: "faceDefect", skin: "skin", pose: "dullPose", angle: "badView", detail: "details" } },
} as const;
type Experiment = keyof typeof configs;
const isExperiment = (value: unknown): value is Experiment => typeof value === "string" && Object.hasOwn(configs, value);
const object = (value: unknown, label: string): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Некорректное поле: " + label);
  return value as Record<string, unknown>;
};

export function parseExperiment(experiment: Experiment, input: unknown, rawKey: unknown) {
  const { width, fields } = configs[experiment];
  const votes = object(input, "экспорт голосования");
  if (votes.version !== 1 || !Array.isArray(votes.scenes) || votes.scenes.length !== 4) throw new Error("Ожидается экспорт голосования версии 1 с четырьмя сценами");
  const work = object(votes.works, "works");
  const key = object(rawKey, "ключ эксперимента");
  const ids = Array.from({ length: width * 4 }, (_, i) => String(i + 1).padStart(2, "0"));
  if ([work, key].some(o => Object.keys(o).length !== ids.length || ids.some(id => !Object.hasOwn(o, id)))) throw new Error("Номера работ не совпадают с экспериментом");
  const seen = new Set<string>();
  const scenes = votes.scenes.map((value, i) => {
    const s = object(value, "сцена");
    const numbers = ids.slice(i * width, (i + 1) * width);
    if (typeof s.none !== "boolean" || (s.best !== null && (typeof s.best !== "string" || !numbers.includes(s.best)))) throw new Error("Некорректный выбор лучшей работы");
    if (s.none && (s.best !== null || numbers.some(id => object(work[id], id).publish === true))) throw new Error("«Ни одна» конфликтует с выбором в сцене");
    return { none: s.none, best: s.best };
  });
  const rows = ids.map((number, i) => {
    const scene = Math.floor(i / width) + 1;
    const reveal = key[number];
    const valid = width === 4 ? /^[A-D][1-4]$/ : /^[A-C][1-4]-[01]$/;
    if (typeof reveal !== "string" || !valid.test(reveal) || Number(reveal[1]) !== scene || seen.has(reveal)) {
      throw new Error("Ключ не соответствует матрице эксперимента");
    }
    seen.add(reveal);
    const v = object(work[number], number);
    if (v.rating !== null && (typeof v.rating !== "number" || !Number.isInteger(v.rating) || v.rating < 1 || v.rating > 5)
      || typeof v.comment !== "string" || v.comment.length > 10_000 || typeof v.publish !== "boolean" || typeof v.like !== "boolean") {
      throw new Error("Некорректный отзыв для " + number);
    }
    const flags: Record<string, boolean> = {};
    const reasons: TasteReason[] = [];
    for (const [k, reason] of Object.entries(fields)) {
      if (typeof v[k] !== "boolean") throw new Error("Некорректная отметка " + k + " у " + number);
      flags[k] = v[k];
      if (v[k]) reasons.push(reason);
    }
    return { number, reveal, scene, rating: v.rating, like: v.like, publish: v.publish,
      best: scenes[scene - 1].best === number, comment: v.comment, flags, reasons };
  });
  return { experiment, filename: configs[experiment].filename, scenes, rows };
}

type Dataset = ReturnType<typeof parseExperiment>;
const file = (dir: string) => join(dir, ".taste-experiment-staging.json");
export async function staged(dir: string): Promise<Dataset[]> {
  try {
    const { version, datasets } = JSON.parse(await readFile(file(dir), "utf8"));
    if (version !== 1 || !Array.isArray(datasets)) throw new Error("Повреждено хранилище импорта");
    return datasets;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}

function votesAsObservations(datasets: Dataset[]): TasteObservation[] {
  return datasets.flatMap(d => d.rows.map(r => ({
    source: d.experiment, scene: String(r.scene), rating: r.rating ?? undefined,
    best: r.best, verdict: r.like ? "like" : undefined,
    publish: r.publish ? true : d.scenes[r.scene - 1].none ? false : undefined,
    note: r.comment, reasons: r.reasons,
  })));
}

function preview(datasets: Dataset[]) {
  const evidence = votesAsObservations(datasets);
  return { datasets: datasets.map(d => ({ ...d, rows: d.rows.map(({ reveal: _reveal, ...r }) => r) })), profile: summarizeTaste(evidence) };
}

type Preview = ReturnType<typeof preview>;
const pending = new Set<string>();
export async function tasteImports(dir: string, input?: unknown, experimentRoot = resolve("local")): Promise<Preview & { candidate?: Preview }> {
  if (input === undefined) return preview(await staged(dir));
  const req = object(input, "операция");
  if (!isExperiment(req.experiment)) throw new Error("Неизвестный эксперимент");
  const id = req.experiment;
  if (pending.has(dir)) throw new Error("Импорт уже выполняется");
  pending.add(dir);
  try {
    const datasets = await staged(dir);
    const exists = datasets.some(d => d.experiment === id);
    if (req.action === "rollback") {
      if (!exists) throw new Error("Эксперимент ещё не импортирован");
      const next = datasets.filter(d => d.experiment !== id);
      await writeAtomic(file(dir), JSON.stringify({ version: 1, datasets: next }, null, 2));
      return preview(next);
    }
    if (req.action !== "preview" && req.action !== "stage") throw new Error("Неизвестная операция");
    if (req.filename !== configs[id].filename) throw new Error("Выберите " + configs[id].filename);
    if (exists) throw new Error("Эксперимент уже импортирован. Для замены сначала выполните откат.");
    let key: unknown;
    try { key = JSON.parse(await readFile(join(experimentRoot, id + "-experiment", "reveal", "key.json"), "utf8")); }
    catch { throw new Error("Не найден локальный ключ эксперимента " + id.toUpperCase()); }
    const dataset = parseExperiment(id, req.votes, key);
    if (req.action === "preview") return { ...preview(datasets), candidate: preview([dataset]) };
    await mkdir(dir, { recursive: true });
    const next = [...datasets, dataset];
    await writeAtomic(file(dir), JSON.stringify({ version: 1, datasets: next }, null, 2));
    return preview(next);
  } finally { pending.delete(dir); }
}

const themes: Record<Experiment, string[]> = {
  ns050: ["One Last Song", "Your Turn", "Rainy Ride", "Going Up"],
  ns050b: ["Cherry Kiss", "Ride With Me", "Just One More Swim", "Dancing Into Sunset"],
  ns050c: ["Velvet Temptation", "Crimson Riviera", "Golden Freedom", "Lazy Sunday"],
};

/** For isolated review only. The production planning path never reads staged experiments. */
export async function experimentTaste(dir: string, experimentRoot = resolve("local")) {
  const datasets = await staged(dir);
  const records = votesAsObservations(datasets);
  let i = 0;
  for (const dataset of datasets) {
    const location = join(experimentRoot, dataset.experiment + "-experiment", "reveal");
    const key = object(JSON.parse(await readFile(join(location, "key.json"), "utf8")), "ключ");
    const prior = await readFile(join(location, "snapshot.json"), "utf8").then(s => JSON.parse(s)).catch(() => undefined);
    for (const row of dataset.rows) {
      const expected = dataset.experiment === "ns050" ? /^[A-D][1-4]$/ : /^[A-C][1-4]-[01]$/;
      if (!expected.test(row.reveal) || key[row.number] !== row.reveal || Number(row.reveal[1]) !== row.scene) {
        throw new Error("Сохранённое соответствие работ не совпадает с локальным ключом");
      }
      const job = JSON.parse(await readFile(join(location, row.reveal + ".json"), "utf8"));
      const actual = graphPositive(job.graph);
      const file = await readFile(join(location, row.reveal + ".png"));
      const hash = (v: string | Buffer) => createHash("sha256").update(v).digest("hex");
      if (job.name !== row.reveal || job.scene !== row.scene || !actual || actual !== job.positive
        || hash(actual) !== job.sha256 || hash(file) !== job.sha256PNG) {
        throw new Error("Граф, текст или оригинал не совпадают с записью эксперимента");
      }
      const group = row.reveal[0];
      const plan = await readFile(join(location, group + ".json"), "utf8").then(s => JSON.parse(s)?.plans?.[0]).catch(() => undefined);
      const obs = records[i++];
      const concept = themes[dataset.experiment][row.scene - 1];
      obs.conceptId = dataset.experiment + "/" + row.scene;
      obs.local = { collection: dataset.experiment, image: row.number + ".png" };
      obs.date = Number.isFinite(job.finished) ? new Date(job.finished).toISOString() : undefined;
      obs.art = { positive: actual, positiveSource: "graph", brief: prior?.theme,
        concept, shot: plan?.frames?.[row.scene - 1]?.summary, model: job.model ?? job.unet, format: "thematic", resolution: "standard" };
    }
  }
  return records;
}
