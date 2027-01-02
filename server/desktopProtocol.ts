import { premiumBlock } from "../src/desktopEdition.ts";
import { isDeepStrictEqual as same } from "node:util";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { DesktopAssignment, DesktopEdition } from "../src/desktopEdition.ts";
import { Changed, Stop, hash } from "./publicationGuard.ts";

const protocol = { orientation: "desktop", desktopVersion: 1 } as const;
export const discovery = {
  ...protocol,
  operations: ["capabilities", "status", "prepare", "review", "validate", "activate"],
  format: "Desktop Edition v1",
  pngWidths: { thumb: 480, preview: 1280, fullHd: 1920, qhd: 2560, uhd: 3840 },
  optional: ["uhd"],
  methods: ["original", "lanczos3", "RealESRGAN_x4plus_anime_6B-x4-lanczos3"],
  provenance: "cleaned-qhd-v1",
  withdraw: false,
};
const premiumProtocol = {
  orientation: "desktop",
  desktopVersion: 2,
  dryRun: true,
  capability: "desktop.premiumQhd.v1",
};
export const premiumDiscovery = {
  ...discovery,
  ...premiumProtocol,
  format: "Desktop Edition v2",
  provenance: "cleaned-qhd-v2",
  methods: ["diffusion-premium", ...discovery.methods],
  operations: discovery.operations.filter((op) => op !== "activate"),
};
const publishProtocol = {
  ...premiumProtocol, dryRun: false, mode: "publish", publication: "desktop.premiumQhd.publish.v1",
};
export const publishDiscovery = { ...premiumDiscovery, ...publishProtocol, operations: discovery.operations };
export const publishingPremium = () => process.env.NEUROSTUDIO_PREMIUM_PUBLISH === "1";
const capabilities = () => publishingPremium() ? publishDiscovery : premiumDiscovery;

export const request = (operation: string, fields = {}) =>
  JSON.stringify({ version: 1, ...protocol, operation, ...fields });
export const serialize = (value: unknown) => JSON.stringify(value, null, 2) + "\n";
export const assets = (entry: DesktopEdition) =>
  entry.works.flatMap((w) => [w.thumb, w.preview, ...Object.values(w.downloads)]);
export const catalogPath = "desktop/catalog.json";
export type Catalog = { schemaVersion: 1; revision: string; editions: DesktopEdition[] };
export function requireMatch(
  value: unknown,
  message = "Ответ сайта отличается от проверенного выпуска. Повторите подготовку.",
): asserts value {
  if (!value) throw new Changed(message);
}
const update = "Обновите подключение. Нужен Desktop Edition v1 с cleaned-qhd-v1.";
const invalid = "Проверьте состав и целостность PNG и повторите подготовку.";
const messages: Record<string, string> = {
  NOT_ENABLED: update,
  UNSUPPORTED_ORIENTATION: update,
  UNSUPPORTED_VERSION: update,
  UNKNOWN_OPERATION: update,
  INVALID_REQUEST: update,
  INVALID_EDITION: "Проверьте состав, обложку и размеры Desktop.",
  UNSAFE_METADATA: "Исключите приватные данные из публичных подписей.",
  UNSAFE_PNG: invalid,
  INVALID_MEDIA: invalid,
  INVALID_PREMIUM_PROOF: "Проверьте происхождение Premium и заново подтвердите выбор.",
  PREMIUM_PIXEL_MISMATCH: "Пиксели QHD не совпадают с подтверждением Premium.",
  HASH_MISMATCH: invalid,
  MISSING_FILE: invalid,
  UNRELATED_DERIVATIVE: invalid,
  INVALID_CATALOG: "Каталог сайта повреждён или изменился.",
  IDENTITY_CONFLICT: "Эта работа уже использована или снята с публикации.",
  UNEXPECTED_FILE: invalid,
  PRIVATE_LOCATION: "Нужна отдельная приватная папка.",
  FULL_HISTORY_REQUIRED: "Нужен полный клон с историей.",
  INVALID_INPUT: invalid,
  STALE_BASE: "Изменилась main. Подготовьте выпуск заново.",
  STALE_REVIEW: "Подтверждение устарело. Повторите просмотр.",
};
export function response(raw: string, version: 1 | 2 = 1) {
  let reply;
  try {
    reply = JSON.parse(raw);
  } catch {
    throw new Changed(update);
  }
  requireMatch(reply?.version === 1, update);
  if (reply.ok !== true) {
    const code = reply.error?.code;
    if (
      version === 2 &&
      ["NOT_ENABLED", "UNSUPPORTED_VERSION", "UNKNOWN_OPERATION", "INVALID_REQUEST", "DRY_RUN_ONLY"].includes(
        code,
      )
    )
      throw new Changed(premiumBlock);
    if (code === "BUSY") throw new Stop("Папка сайта занята. Повторите проверку позже.");
    const reason =
      typeof code === "string" && Object.hasOwn(messages, code) ? messages[code] + " (" + code + ")" : update;
    throw new Changed(reason + (Number.isInteger(reply.error?.scene) ? " Работа №" + reply.error.scene : ""));
  }
  requireMatch(
    reply.error == null &&
      reply.data?.orientation === "desktop" &&
      reply.data.desktopVersion === version &&
      (version === 1 || (reply.data.dryRun === !publishingPremium() && reply.data.capability === premiumProtocol.capability &&
        (publishingPremium() ? reply.data.mode === "publish" && reply.data.publication === publishProtocol.publication
          : reply.data.mode === undefined && reply.data.publication === undefined))),
    version === 2 ? premiumBlock : update,
  );
  return reply.data;
}
export function checkDesktop(data: unknown, version: 1 | 2 = 1) {
  const {releaseMetadata, ...base} = (data ?? {}) as Record<string, unknown>;
  const expected = version === 2 ? capabilities() : discovery;
  requireMatch(same(base, expected), version === 2 ? premiumBlock : update);
  const metadata = releaseMetadata as {capability?:string; themes?:unknown};
  if (metadata?.capability !== "desktop.releaseMetadata.v1") return expected;
  const themes = metadata.themes;
  requireMatch(Array.isArray(themes) && themes.every(t => typeof t === "string" && t.trim() === t && t && t !== "Myth") &&
    new Set(themes).size === themes.length, "Обновите словарь тем Desktop.");
  return {...expected, releaseMetadata:{capability:metadata.capability, themes:themes as string[]}};
}

// A preview owns its loopback server until explicitly dismissed or the CLI TTL expires.
export async function desktopCommand(
  app: string,
  folder: string,
  operation: string,
  signal: AbortSignal,
  fields = {},
  version: 1 | 2 = 1,
) {
  signal.throwIfAborted();
  const env: NodeJS.ProcessEnv = {};
  if (version === 2) {
    requireMatch(capabilities().operations.includes(operation), premiumBlock);
    if (publishingPremium()) env.NDV_DESKTOP_PREMIUM_PUBLISH = "1";
    else env.NDV_DESKTOP_PREMIUM_DRY_RUN = "1";
  }
  for (const key of [
    "PATH",
    "SystemRoot",
    "HOME",
    "APPDATA",
    "LOCALAPPDATA",
    "LANG",
    "TMP",
    "TEMP",
    "USERPROFILE",
  ])
    env[key] = process.env[key];
  const child = spawn(process.execPath, ["--experimental-strip-types", "scripts/studio.mjs", folder], {
    cwd: app,
    windowsHide: true,
    env,
    stdio: ["pipe", "pipe", "ignore"],
  });
  const stop = () => {
    child.kill();
  };
  const closed = new Promise<number | null>((resolve) => child.once("close", resolve));
  const timeout = setTimeout(stop, 240000);
  signal.addEventListener("abort", stop, { once: true });
  try {
    const raw = await new Promise<string>((resolve, reject) => {
      const lines = createInterface({ input: child.stdout });
      lines.once("line", (line) => {
        lines.close();
        resolve(line);
      });
      child.once("error", reject);
      child.once("close", () => reject(new Stop("CLI остановлен. Повторите проверку.")));
      child.stdin.on("error", () => {}).end(request(operation, { ...fields, desktopVersion: version, ...(version === 2 && publishingPremium() ? {mode:"publish"} : {}) }));
    });
    const data = response(raw, version);
    if (operation !== "review") requireMatch((await closed) === 0);
    signal.throwIfAborted();
    return {
      data,
      stop,
      closed,
      alive: () => child.exitCode === null && child.signalCode === null && !child.killed,
    };
  } catch (e) {
    stop();
    throw e;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", stop);
  }
}

export function verifyAssignment(
  actual: DesktopAssignment,
  base: string,
  manifest: string,
  catalog: Catalog,
) {
  const local: DesktopEdition = JSON.parse(manifest);
  const entry = actual.entry;
  const publish = local.version === 2 && publishingPremium();
  const negotiated = publish ? publishProtocol : local.version === 2 ? premiumProtocol : protocol;
  if (publish) Object.assign(local, {publication:publishProtocol.publication});
  if (local.version === 2) for (const w of local.works) delete w.proof;
  const slug = /^desktop-[a-f0-9]{20}$/;
  requireMatch(
    entry?.release &&
      slug.test(entry.release.id) &&
      entry.release.id === entry.release.slug &&
      entry.works?.length === local.works.length,
  );
  const cover = local.release.members.indexOf(local.release.cover);
  local.release.id = local.release.slug = entry.release.id;
  local.release.members = local.works.map((w, i) => {
    const { id, slug: name } = entry.works[i];
    requireMatch(Number.isSafeInteger(id) && id > 0 && slug.test(name));
    w.slug = name;
    return (w.id = id);
  });
  local.release.cover = local.release.members[cover];
  for (const file of assets(local)) file.path = "media/" + file.sha256 + ".png";
  requireMatch(
    same(local, entry) &&
      new Set(local.release.members).size === local.works.length &&
      new Set(entry.works.map((w) => w.slug)).size === local.works.length,
  );
  const prior = catalog.editions.find((e) => e.release.id === entry.release.id);
  if (prior) requireMatch(same(prior, entry));
  const next = prior
    ? catalog
    : {
        schemaVersion: 1,
        revision: String(BigInt(catalog.revision) + 1n),
        editions: [...catalog.editions, entry],
      };
  const catalogSha256 = hash(serialize(next));
  const reviewId = hash(JSON.stringify([1, negotiated, base, hash(manifest), catalogSha256, entry]));
  const paths = [catalogPath, ...new Set(assets(entry).map((f) => "desktop/" + f.path))];
  requireMatch(
    same(actual, { ...negotiated, base, reviewId, entry, catalogSha256, revision: next.revision, paths }),
  );
  return { existing: !!prior, next };
}
