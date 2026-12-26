import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { isArtDirection } from "../src/artDirection.ts";
import type { FrameRecord } from "../src/collection.ts";
import { isCollectionFormat } from "../src/collectionFormat.ts";
import { FIELDS, graphImageSize, depthOf, type Graph } from "../src/comfy.ts";
import { readConditioning } from "../src/depth.ts";
import { IMAGE_MODELS, isModelId } from "../src/imageModels.ts";
import { repeatNegative } from "../src/negativePrompt.ts";
import { readFramePose } from "../src/poses.ts";
import { collectionDir, parseFrame, parseVariant, readManifest, RegenError } from "../src/regenerate.ts";
import { RN } from "../src/repair.ts";
import type { Evidence, VariantDetails } from "../src/variantDetails.ts";
import { linkedBatches } from "./history.ts";
import { negativeHistory, promptInput } from "./variantPrompts.ts";

type Conflict = VariantDetails["conflicts"][number];
type Data = Record<string, unknown>;
const object = (v: unknown): Data => v && typeof v === "object" && !Array.isArray(v) ? v as Data : {};
const flag = (v: unknown) => typeof v === "boolean" ? v : undefined;
const number = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : undefined;
const model = (v: unknown) => isModelId(v) ? v : undefined;
const size = (w: unknown, h: unknown): [number,number] | undefined => number(w) && number(h) ? [Number(w),Number(h)] : undefined;
const format = (v: unknown) => isCollectionFormat(v) ? v : undefined;
const differs = (a: unknown,b: unknown) => a !== undefined && b !== undefined && JSON.stringify(a) !== JSON.stringify(b);

function readPose(value: unknown) {
  const pose = readFramePose(value);
  if (!pose || !/^[a-zA-Z0-9_-]{1,60}$/.test(pose.id)) return;
  return { id:pose.id, asPlanned:pose.promptAsPlanned, version:pose.catalogVersion };
}

// Follow the active model branch only. A detached checkpoint in the same graph is not evidence.
function renderModel(graph: Graph, sampler: string) {
  let link = graph[sampler]?.inputs?.model;
  const seen = new Set<string>();
  while (Array.isArray(link) && typeof link[0] === "string" && link[1] === 0 && !seen.has(link[0])) {
    seen.add(link[0]);
    const node = graph[link[0]];
    if (!node?.inputs) break;
    if (node.class_type === "UNETLoader") {
      return IMAGE_MODELS.find(m => m.checkpoint === node.inputs.unet_name)?.id;
    }
    if (node.class_type === "ComfySwitchNode") {
      const sw = node.inputs.switch;
      const choice = Array.isArray(sw) && typeof sw[0] === "string" ? graph[sw[0]]?.inputs?.value : sw;
      if (typeof choice !== "boolean") break;
      link = node.inputs[choice ? "on_true" : "on_false"];
    } else if (node.class_type === "AnimaLLLiteApply" || node.class_type === "LoraLoaderModelOnly") {
      link = node.inputs.model;
    } else break;
  }
}

// A false edit flag describes just one step. Trace earlier explicit edits
// in the same frame without reading any sibling prompts or graphs.
function previousEdit(records: FrameRecord[], frame: number, variant?: number) {
  while (variant) {
    const matches = records.filter(r => r?.frame === frame && (r.variant ?? 1) === variant);
    const parent = matches[0];
    if (matches.length !== 1 || parent.repair || parent.status !== "done") break;
    if (parent.promptEdited === true) return variant;
    const source = number(parent.sourceVariant);
    if (!source || source >= variant) break;
    variant = source;
  }
}

async function savedRun(dir: string, batches: string, id: string, conflicts: Set<Conflict>) {
  let match: Data | undefined;
  try {
    for await (const batch of linkedBatches(dir,batches)) {
      if (!batch.collectionIds.includes(id)) continue;
      if (match || batch.collectionIds.indexOf(id) !== batch.collectionIds.lastIndexOf(id)) {
        conflicts.add("planning");
        return {};
      }
      match = batch;
    }
  } catch { return {}; }
  return match ?? {};
}

async function sidecar(file: string): Promise<Data> {
  try {
    if ((await lstat(file)).isFile()) return object(JSON.parse(await readFile(file,"utf8")));
  } catch { /* Older or interrupted collections can have only the manifest. */ }
  return {};
}

export async function variantDetails(dir: string, batches: string, id: string, frameId: string, variantId: string): Promise<VariantDetails> {
  const folder = collectionDir(dir,id);
  const missing = () => new RegenError("SOURCE_UNAVAILABLE","Нет данных о варианте",404);
  const localFolder = await lstat(folder).then(s=>s.isDirectory(),()=>false);
  if (!localFolder || !await lstat(join(folder,"collection.json")).then(s=>s.isFile(),()=>false)) throw missing();
  const m = await readManifest(dir,id);
  const frame = parseFrame(frameId,m.frameCount ?? 4);
  const variant = parseVariant(variantId);
  const records = m.frames.filter(f => f?.frame === frame && (f.variant ?? 1) === variant);
  if (records.length !== 1) throw missing();
  const rec = records[0];
  const stem = "scene-"+String(frame).padStart(2,"0");
  const name = stem+"-v"+String(variant).padStart(2,"0");
  const recovered = rec.sourceVariant != null && (rec.status === "submitted" || rec.status === "pending");
  if (rec.status !== "done" && !recovered) throw missing();
  const conflicts = new Set<Conflict>();
  const valid = rec.png === name+".png" || (variant === 1 && rec.png === stem+".png");
  if (rec.png && !valid) conflicts.add("identity");
  const file = valid ? rec.png!.slice(0,-4) : name;
  let side = rec.png && !valid ? {} : await sidecar(join(folder,file+".json"));
  if (recovered && side.status !== "done") throw missing();
  if ((side.frame !== undefined && side.frame !== frame) || (side.variant !== undefined && side.variant !== variant)
    || (side.status !== undefined && side.status !== "done") || differs(side.promptId,rec.promptId)) {
    conflicts.add("identity");
    side = {};
  }
  function evidence<T>(field: Conflict, graph?: T, variant?: T, collection?: T, run?: T): Evidence<T> | undefined {
    const values = { graph,variant,collection,run };
    let result: Evidence<T> | undefined;
    for (const from of ["graph","variant","collection","run"] as const) {
      const value = values[from];
      if (value === undefined) continue;
      if (!result) result = {value,from};
      else if (differs(result.value,value)) conflicts.add(field);
    }
    return result;
  }

  const run = await savedRun(dir,batches,id,conflicts);
  const personalization = object(run.personalization);
  const mode = run.planningMode;
  const planning: VariantDetails["planning"] = {
    mode:mode === "classic" || mode === "freedom" || mode === "enhanced" ? mode : undefined,
    direction:isArtDirection(run.artDirection) ? run.artDirection : undefined,
    format:evidence("planning",undefined,undefined,format(m.collectionFormat),format(run.collectionFormat)),
    memory:flag(personalization.memoryApplied),
    taste:flag(personalization.tasteApplied),
    evolution:flag(object(run.promptEvolution).applied),
  };
  if (differs(side.sourceVariant,rec.sourceVariant) || differs(side.promptEdited,rec.promptEdited)) conflicts.add("origin");
  const source = number(side.sourceVariant) ?? number(rec.sourceVariant);
  const sourceVariant = source && source < variant ? source : undefined;
  if (source !== undefined && !sourceVariant) conflicts.add("origin");
  const repair = !!(rec.repair || side.repair);
  const graph = object(side.graph) as Graph;
  const sampler = repair ? RN.sampler : FIELDS.seed.node;
  const ks = graph[sampler]?.class_type === FIELDS.seed.cls ? graph[sampler].inputs : undefined;
  const positive = evidence("positive",promptInput(graph,"positive",sampler),typeof side.positive === "string" ? side.positive : undefined);
  const next = repeatNegative(side,rec.sourceVariant != null);
  const negative = repair ? negativeHistory(graph,{text:"",source:"unknown"},sampler) : negativeHistory(graph,next);
  const repeat = !repair && negative && negative.text !== next.text ? next : undefined;
  if (repeat || differs(side.negativeInput,side.negativeOverride) || differs(side.negativeSource,next.source)) conflicts.add("negative");
  for (const state of [object(side.negativePrompt),rec.negativePrompt]) {
    if (negative && differs(flag(state?.textEnabled),!!negative.text.trim())) conflicts.add("negative");
  }
  const pose = readPose(side.pose);
  const recordedPose = readPose(rec.pose);
  if (differs(pose,recordedPose)) conflicts.add("pose");
  const a = readConditioning(side.conditioning);
  const b = readConditioning(rec.conditioning);
  const conditioning = a ?? b;
  if (a?.mode === "depth" && b?.mode === "depth" && a.mapId !== b.mapId) conflicts.add("depth");
  let graphDepth: boolean | undefined;
  let dimensions: [number,number] | undefined;
  const checkpoint = ks ? renderModel(graph,sampler) : undefined;
  if (ks && !repair) {
    try {
      const d = depthOf(graph);
      if (d && d.image && d.patch) graphDepth = true;
      else if (!d && checkpoint) graphDepth = false;
    } catch { /* No verified model branch. */ }
    try {
      const pixels = graphImageSize(graph);
      if (pixels) dimensions = size(...pixels);
    } catch { /* Missing or malformed latent. */ }
  }
  const edited = flag(side.promptEdited) ?? flag(rec.promptEdited);
  const detail: VariantDetails = {
    frame, variant, positive, negative, repeat, sourceVariant, repair, planning,
    edited,
    inheritedEdit:edited === false && !repair && !conflicts.has("origin") ? previousEdit(m.frames,frame,sourceVariant) : undefined,
    model:evidence("model",checkpoint,model(side.model),model(rec.model)),
    seed:evidence("seed",number(ks?.seed),number(side.seed),number(rec.seed)),
    size:evidence("size",dimensions,undefined,size(m.generation?.width,m.generation?.height),size(run.width,run.height)),
    pose:pose ?? recordedPose,
    depth:evidence("depth",graphDepth,a && a.mode==="depth",b && b.mode==="depth"),
    skipped:conditioning?.mode === "text" ? ("reason" in conditioning ? conditioning.reason : "dropped") : undefined,
    conflicts:[...conflicts],
  };
  return detail;
}
