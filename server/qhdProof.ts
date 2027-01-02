import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isDeepStrictEqual as equal } from "node:util";
import { crc32 } from "node:zlib";
import sharp from "sharp";
import { sceneryPass } from "../src/collection.ts";
import type { Graph } from "../src/comfy.ts";
import { safeImagePath } from "./collections.ts";
import { premiumGraph } from "./premium.ts";
import { restore, type Profile } from "./premiumGroups.ts";
import { recoveryGraph } from "./recovery.ts";

export type PremiumProof = {
  kind: "diffusion-premium";
  profile: Profile;
  method: "lanczos-anima-v1";
  scale: 2;
  steps: 18;
  cfg: 4;
  denoise: 0.14 | 0.22;
  base: { width: 1280; height: 720; sha256: string; graphSha256: string };
  output: { width: 2560; height: 1440; sha256: string; graphSha256: string };
  retry?: { attempt: 1 | 2; originalSha256: string; originalGraphSha256: string };
};

const sha = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");
const graphHash = (graph: Graph) => sha(JSON.stringify(graph));
function check(ok: unknown): asserts ok {
  if (!ok) throw Error("Неполное подтверждение Premium QHD");
}
async function regular(path: string) {
  const stat = await lstat(path);
  check(stat.isFile() && stat.size <= 64 * 1024 * 1024);
}
async function read(path: string) {
  await regular(path);
  return readFile(path);
}
async function json(path: string) {
  return JSON.parse((await read(path)).toString("utf8"));
}

function executed(graph: Graph, actual: Graph, upload?: string) {
  const copy = structuredClone(actual);
  if (upload) check(equal(Reflect.get(copy.source, "is_changed"), [upload]));
  for (const node of Object.values(copy)) Reflect.deleteProperty(node, "is_changed");
  check(equal(copy, graph));
}
function history(record: { graph: Graph; promptId: string; history: any }, upload?: string) {
  const { graph, promptId, history: h } = record;
  check(
    typeof promptId === "string" &&
      promptId &&
      h.prompt[1] === promptId &&
      h.status.completed === true &&
      h.status.status_str === "success",
  );
  // ComfyUI may annotate LoadImage only in the PNG, after queue submission.
  executed(graph, h.prompt[2], h.prompt[2].source?.is_changed === undefined ? undefined : upload);
  const output = upload ? "premium" : "46";
  const images = h.outputs[output].images;
  check(images.length === 1 && images[0].type === "output");
  const { metadata, filename, subfolder } = images[0];
  const prefix = String(graph[output].inputs.filename_prefix);
  check(metadata.width === (upload ? 2560 : 1280) && metadata.height === (upload ? 1440 : 720));
  check((subfolder.replaceAll("\\", "/") + "/" + filename).startsWith(prefix + "_"));
  return images[0];
}

// Only the rejected ancestor of a technical retry may have lost its IDAT tail.
// Its complete ComfyUI prompt must still agree with the recorded execution.
async function image(bytes: Buffer, graph: Graph, upload?: string, allowPartial = false) {
  const width = upload ? 2560 : 1280,
    height = upload ? 1440 : 720;
  check(
    bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" && bytes.toString("ascii", 12, 16) === "IHDR",
  );
  check(
    bytes.readUInt32BE(16) === width &&
      bytes.readUInt32BE(20) === height &&
      bytes[24] === 8 &&
      bytes[25] === 2,
  );
  let prompt = false,
    complete = false;
  for (let i = 8; i + 12 <= bytes.length;) {
    const end = i + 12 + bytes.readUInt32BE(i);
    const type = bytes.toString("latin1", i + 4, i + 8);
    if (end > bytes.length && allowPartial && type === "IDAT") break;
    check(end <= bytes.length && crc32(bytes.subarray(i + 4, end - 4)) === bytes.readUInt32BE(end - 4));
    check(type !== "acTL");
    if (type === "tEXt" && bytes.toString("latin1", i + 8, i + 15) === "prompt\0") {
      check(!prompt);
      executed(graph, JSON.parse(bytes.toString("utf8", i + 15, end - 4)), upload);
      prompt = true;
    }
    if (type === "IEND") {
      check(end === bytes.length && end === i + 12);
      complete = true;
      break;
    }
    i = end;
  }
  check(prompt && (complete || allowPartial));
  if (complete)
    await sharp(bytes, { failOn: "warning", limitInputPixels: width * height })
      .raw()
      .toBuffer();
}

async function verify(dir: string, id: string, file: string, version: string) {
  const path = safeImagePath(dir, id, file);
  const scene = /^scene-(\d{2})(?:-v(\d{2}))?\.png$/.exec(file);
  const selection = /^(?:retry-([12])-)?(gentle|balanced)$/.exec(version);
  check(path && scene && selection && (await lstat(dirname(path))).isDirectory());
  const profile = selection[2] as Profile;
  const manifest = await json(join(dirname(path), "collection.json"));
  const matches = manifest.frames.filter((f: { png: string }) => f.png === file);
  const frame = matches[0];
  check(
    matches.length === 1 &&
      frame.status === "done" &&
      frame.frame === Number(scene[1]) &&
      frame.variant === Number(scene[2] ?? 1),
  );
  const original = await json(path.slice(0, -3) + "json");
  check(
    original.model === "crimson-oath-v03" &&
      original.model === frame.model &&
      original.frame === frame.frame &&
      original.variant === frame.variant &&
      original.seed === frame.seed &&
      original.promptId === frame.promptId,
  );
  const first: Graph = original.graph;
  const scenery = manifest.generation?.contentMode === "scenery" || original.contentMode === "scenery";
  if (scenery) {
    check(original.contentMode === "scenery" && sceneryPass(manifest.generation, original.model) &&
      !frame.poseControl && !original.poseControl && !first.apply && !first.map && !selection[1]);
  }
  const save = first["46"],
    decode = first["90:73"],
    sampler = first["90:76"],
    latent = first["90:74"];
  check(
    save.class_type === "SaveImage" &&
      equal(save.inputs.images, ["90:73", 0]) &&
      String(save.inputs.filename_prefix).endsWith("/" + file.slice(0, -4)) &&
      decode.class_type === "VAEDecode" &&
      equal(decode.inputs.samples, ["90:76", 0]) &&
      equal(decode.inputs.vae, ["90:72", 0]) &&
      sampler.class_type === "KSampler" &&
      sampler.inputs.seed === frame.seed &&
      sampler.inputs.denoise === 1 &&
      equal(sampler.inputs.latent_image, ["90:74", 0]) &&
      equal(sampler.inputs.positive, ["90:77", 0]) &&
      equal(sampler.inputs.negative, ["90:75", 0]) &&
      latent.class_type === "EmptyLatentImage" &&
      equal(latent.inputs, { width: 1280, height: 720, batch_size: 1 }),
  );
  check(
    first["90:78"].class_type === "UNETLoader" &&
      first["90:72"].class_type === "VAELoader" &&
      first["90:71"].class_type === "CLIPLoader" &&
      ["90:75", "90:77"].every(
        (k) => first[k].class_type === "CLIPTextEncode" && equal(first[k].inputs.clip, ["90:71", 0]),
      ),
  );
  let model = sampler.inputs.model;
  if (equal(model, ["apply", 0])) {
    check(first.apply.class_type === "AnimaLLLiteApply_sdscripts");
    model = first.apply.inputs.model;
  }
  if (equal(model, ["90:84", 0])) {
    const selector = first["90:84"];
    check(
      selector.class_type === "ComfySwitchNode" &&
        equal(selector.inputs.switch, ["90:89", 0]) &&
        first["90:89"].class_type === "PrimitiveBoolean" &&
        typeof first["90:89"].inputs.value === "boolean",
    );
    model = first["90:89"].inputs.value ? selector.inputs.on_true : selector.inputs.on_false;
  }
  if (equal(model, ["90:83", 0])) {
    check(first["90:83"].class_type === "LoraLoaderModelOnly");
    model = first["90:83"].inputs.model;
  }
  check(equal(model, ["90:78", 0]));
  check(equal(history(original), original.image));
  const ancestor = await read(path);
  let sourceId = original.promptId;
  let base = ancestor,
    graph = first,
    source = file,
    retry: PremiumProof["retry"];
  if (selection[1]) {
    const attempt = Number(selection[1]) as 1 | 2;
    const prefix = path + ".retry-" + attempt;
    const r = await json(prefix + ".json");
    check(
      r.n === attempt &&
        r.source === file &&
        r.sourceSHA === sha(ancestor) &&
        r.originalId === original.promptId &&
        r.promptId !== original.promptId &&
        r.state === "done" &&
        r.level === "Pass" &&
        equal(r.report.flags, []) &&
        ["technical", "portrait", "panel"].includes(r.reason) &&
        Number.isSafeInteger(r.seed) &&
        r.seed !== frame.seed,
    );
    graph = recoveryGraph(first, r.reason, "desktop", attempt, r.seed);
    check(equal(graph, r.graph));
    history(r);
    sourceId = r.promptId;
    await image(ancestor, first, undefined, r.reason === "technical");
    source += ".retry-" + attempt + ".png";
    base = await read(prefix + ".png");
    check(sha(base) === r.result && r.result !== r.sourceSHA);
    retry = { attempt, originalSha256: r.sourceSHA, originalGraphSha256: graphHash(first) };
  }
  await image(base, graph);
  const digest = sha(base);
  const prefix = join(dirname(path), source + (profile === "gentle" ? ".gentle" : "") + ".premium");
  const p = await json(prefix + ".json");
  check(
    p.source === source &&
      p.status === "done" &&
      p.sha === digest &&
      p.uploaded === "premium/" + digest + ".png" &&
      typeof p.promptId === "string" &&
      p.promptId &&
      p.promptId !== original.promptId &&
      p.promptId !== sourceId &&
      /^[a-f0-9-]{36}$/.test(p.group),
  );
  await regular(join(dirname(path), "premium-" + p.group + ".json"));
  const group = await restore(dir, id, p.group);
  const item = group.items.find((i) => i.file === source);
  check(
    group.settings.profile === profile &&
      item?.status === "done" &&
      item.operation === p.operation &&
      item.promptId === p.promptId &&
      item.sha === digest &&
      group.history.some(
        (h) =>
          h.event === "done" && h.file === source && h.operation === p.operation && h.promptId === p.promptId,
      ),
  );
  const expected = premiumGraph(graph, 1280, 720, p.uploaded, profile);
  expected.premium.inputs.filename_prefix = "NeuroStudio/Premium/" + p.operation;
  check(equal(expected, p.graph));
  // R4.1 retained the verified operation journal and the executed graph in the
  // result PNG. Check the additional private waitForImages record when present.
  if (scenery || "history" in p) history(p, digest);
  const bytes = await read(prefix + ".png");
  check(sha(bytes) === p.result);
  await image(bytes, expected, digest);
  const proof: PremiumProof = {
    kind: "diffusion-premium",
    profile,
    method: "lanczos-anima-v1",
    scale: 2,
    steps: 18,
    cfg: 4,
    denoise: profile === "gentle" ? 0.14 : 0.22,
    base: { width: 1280, height: 720, sha256: digest, graphSha256: graphHash(graph) },
    output: { width: 2560, height: 1440, sha256: p.result, graphSha256: graphHash(expected) },
    ...(retry ? { retry } : {}),
  };
  return { bytes, proof };
}

export async function provePremium(dir: string, id: string, file: string, version: string) {
  try {
    return await verify(dir, id, file, version);
  } catch {
    throw Error("Не удалось подтвердить происхождение выбранного Premium QHD.");
  }
}

// Called only after explicit approval and a pixel-for-pixel check of the export.
export async function siteProof(proof: PremiumProof, cleaned: Buffer) {
  const { data, info } = await sharp(cleaned, { failOn: "warning", limitInputPixels: 2560 * 1440 })
    .toColourspace("srgb")
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  check(info.width === 2560 && info.height === 1440 && info.channels === 3);
  const p = {
    sourceKind: proof.retry ? "retry" : "generated",
    sourceWidth: proof.base.width,
    sourceHeight: proof.base.height,
    sourceSha256: proof.base.sha256,
    sourceGraphSha256: proof.base.graphSha256,
    retryOfSha256: proof.retry?.originalSha256 ?? null,
    profile: proof.profile,
    refineGraphSha256: proof.output.graphSha256,
    resultSha256: proof.output.sha256,
    cleanedSha256: sha(cleaned),
    pixelSha256: sha(data),
    scale: "2/1",
    pipeline: "lanczos-vae-diffusion-v1",
    cropped: false,
    expanded: false,
    sourceVerified: true,
    refineVerified: true,
  } as const;
  const ownerApproval = sha(
    JSON.stringify([
      "desktop.premiumQhd.v1",
      p.sourceKind,
      p.sourceSha256,
      p.sourceGraphSha256,
      p.retryOfSha256,
      p.profile,
      p.refineGraphSha256,
      p.resultSha256,
      p.cleanedSha256,
      p.pixelSha256,
    ]),
  );
  return { ...p, ownerApproval };
}
