import {createHash} from "node:crypto";
import {recover,recoveryPlan,type Recovery,type Source} from "./recovery.ts";
import {identityAudit} from "../src/identityAudit.ts";
import {reconcileStaging} from "../src/stagedPrompt.ts";
import {features} from "../src/features.ts";
import {assess,reviewCollection,type Policy} from "./localQuality.ts";
import {writeAtomic as saveQuality} from "../src/persistence.ts";
import {join as qcPath} from "node:path";
import {settings as profileSettings,type Profile} from "./premiumGroups.ts";
import { improve,qualityEnabled } from "./premium.ts";
import {readCollection} from "./collections.ts";
import type { GenerationPreview } from "../src/generationPreview.ts";
import { describeScene } from "./scenePreview.ts";
import { resolveNegative } from "../src/negativePrompt.ts";
import { titleOf } from "../src/displayTitle.ts";
import { resolveCollectionFormat, type CollectionFormat } from "../src/collectionFormat.ts";
import { randomInt } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { CodexSelection } from "../src/codexModels.ts";
import { catalog, framing, enabled, prepareMaps, restoreMap } from "../src/poseControl.ts";
import { attach, dependencies, upload, verifyGraph, node, checkJob, poseBase } from "../src/poseWorkflow.ts";
import { conflict, direction, stagedComposition } from "../src/poseDirection.ts";
import { lookupPose } from "../web/src/poses/core.ts";
import { checkControl, atFrame, type Control } from "../web/src/poses/control.ts";
import { MODELS, applyParams, graphImageSize, withResolution, type ComfyClient, type Graph } from "../src/comfy.ts";
import { parseContentMode, type ContentMode } from "../src/contentMode.ts";
import { sceneryMemory, sceneryRequirements } from "../src/scenery.ts";
import type { ResolutionProfile } from "../src/resolution.ts";
import { skillVersion } from "../src/animaSkill.ts";
import { CodexError, directorMode, type BatchOptions, type BatchResult } from "../src/codex.ts";
import type { Resolved, Composition } from "../src/composition.ts";
import { buildJobs, runCollection, slugify, type FrameDepth, type Generation, type Manifest } from "../src/collection.ts";
import { parseDepthChoice, type DepthChoice, type DepthMode } from "../src/depth.ts";
import { DEPTH_DIR, MapIdentityError, adapterInstructions, appliedRecord, decideFrame, depthEnvironment, loadDepthLibrary, textRecord, uploadMap, type DepthEnvironment, type LibraryResult } from "../src/depthLibrary.ts";
import type { PromptPlan } from "../src/promptPlan.ts";
import { MAX_FRAMES, autoMix, type ImageModelAssignment, type ImageModelId } from "../src/imageModels.ts";
import { RunCancelled, runErrorCode, type ErrorCode } from "../src/errors.ts";
import { compileScenes } from "../src/sceneRules.ts";
import { planningHistory } from "./collections.ts";
import type { ArtDirection } from "../src/artDirection.ts";
import { libraryVersion } from "../src/referenceLibrary.ts";
import { tasteContext } from "./taste.ts";
import { buildPreferenceContext } from "./promptEvolution.ts";
import { themeSkipsMemory, plannerHints, creativeMemory, saveCreativeMemory, shotMemory } from "../src/creativeMemory.ts";
import { loadVisualHistory } from "../src/visualHistory.ts";
import { writeAtomic } from "../src/persistence.ts";
import { RegenError, loadSource, parseFrame, parsePositive, parseVariant, frameCountOf, prepareRegenDepth, reserve, runRegeneration } from "../src/regenerate.ts";
import { buildMasks, decodeMask, loadRepairSource, parseRepairRequest, planCrop, repairEnvironment, repairInstructions, reserveRepair, runRepair } from "../src/repair.ts";
import { anatomyCaution, countPoseUses, poseOffer, loadPoseCatalog, selectPoses, type PoseMode, type PoseSelection } from "../src/poses.ts";
import { VIEW_HISTORY_COLLECTIONS, viewHistory, viewNote } from "./poseHistory.ts";

/** NS-026: newest collections whose saved poseIds lower a pose's priority in the next sample. */
export const RECENT_POSE_COLLECTIONS = 12;

export type RunStatus = "idle" | "planning" | "generating" | "completed" | "failed" | "cancelled";

export interface RunState {
  status: RunStatus;
  passes?:{skipped?:number;standard:number;premium:number;stage:string;file?:string;state?:string};
  collectionFormat?: CollectionFormat;
  theme?: string;
  /** Collection currently being generated (the one the gallery marks as running). */
  collectionId?: string;
  title?: string;
  /** Images completed / total across the whole batch. */
  done: number;
  total: number;
  /** 1-based index of the current collection and number of collections in the batch. */
  collection: number;
  collections: number;
  /** Frames per collection and seed variants per frame. */
  frames: number;
  variations: number;
  /** Image model per frame for this run (set at start, never changes). */
  imageModels?: ImageModelAssignment;
  /** Id of the batch folder in output/batches (= run id in GET /api/runs), returned on start. */
  runId?: string;
  cancelRequested?: boolean;
  currentFrame?: number;
  /** False until the first collection.json has been published for this id. */
  manifestReady?: boolean;
  titles?: string[];
  codex?: { model?: string; reasoningEffort?: string };
  /** Set only while/after a targeted regeneration (NS-017) of one image: the same lock and state as a normal run. */
  regeneration?: { collectionId: string; frame: number; variant: number; sourceVariant: number; repair?: true };
  /** NS-020: what Prompt Evolution did for this run (set once the memory has been built). */
  taste?: Awaited<ReturnType<typeof tasteContext>>;
  evolution?: { enabled: boolean; applied: boolean; reason?: string; error?: string };
  /** NS-026: pose selection mode of this run (absent = free, as before). */
  poseSelection?: PoseMode;
  /** NS-027: Depth requested for this run (absent = off, as before); warning = why no frame can get a map right now. */
  depth?: { mode: "auto"; warning?: string };
  /** Ids of collections already saved by this batch. */
  finished: string[];
  /** Original technical message. */
  error?: string;
  /** Stable code of `error` (see src/errors.ts). */
  errorCode?: ErrorCode;
  startedAt?: string;
  finishedAt?: string;
}

export class RunError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly httpStatus: number,
  ) {
    super(message);
  }
}

export interface RunnerDeps {
  /** Controlled local replay only. Never read seeds from the generation HTTP request. */
  replaySeeds?: readonly number[];
  /** objectInfo / uploadImage are needed only for Depth (NS-027; without them Depth falls back to text-only) and for repair (NS-031). */
  client: Pick<ComfyClient, "systemStats" | "checkDependencies" | "submit" | "waitForImages" | "download"> & Partial<Pick<ComfyClient, "objectInfo" | "uploadImage">>;
  /** ONE call for the whole batch. */
  plan: (o: BatchOptions) => Promise<BatchResult>;
  baseGraph: Graph;
  /** For tests: replaces the local Preference Memory builder. */
  preferenceContext?: typeof buildPreferenceContext;
  /** For tests: fixes the pose sample seed (default: random per run, always saved in batch-plan.json). */
  poseSeed?: () => number;
  /** For tests: another pose catalog file. */
  poseCatalogPath?: string;
  /** NS-027: local Depth library folder (default local/depth or NEUROSTUDIO_DEPTH_DIR). */
  depthDir?: string;
  collectionsDir: string;
  batchesDir: string;
  log?: (s: string) => void;
}

const idle = (): RunState => ({ status: "idle", done: 0, total: MAX_FRAMES, collection: 0, collections: 1, frames: MAX_FRAMES, variations: 1, finished: [] });

/** Everything a run needs, validated once at start and frozen: later changes to the request or the UI form cannot affect it. */
export interface RunSettings {
  recovery?:Recovery;
  premium?:boolean;
  enhancement?:{profile:Profile;policy:Policy};
  poseControl?:Control;
  contentMode?: ContentMode;
  enhanced?: boolean;
  requireReference?: boolean;
  artDirection?: ArtDirection;
  referenceLibrary?: boolean;
  creativeMemory?: boolean;
  theme?: string;
  collections: number;
  frames: number;
  variations: number;
  resolutionProfile: ResolutionProfile;
  imageModels: ImageModelAssignment;
  composition?: Composition;
  codex: CodexSelection;
  /** NS-020: add Preference Memory to the (single) Codex request. */
  promptEvolution: boolean;
  collectionFormat: CollectionFormat;
  /** Optional pose selection is independent of collection format. */
  poseSelection: PoseMode;
  /** NS-027: "auto" = a verified depth map is added to frames that clearly fit it (needs poseSelection "auto"); "off" = as before. */
  depth: DepthMode;
}

interface DepthRun {
  lib: LibraryResult;
  env: DepthEnvironment | null;
  /** Map id -> LoadImage value, or the upload error (one attempt per run). */
  uploads: Map<string, string | Error>;
}

const deepFreeze = <T>(o: T): T => {
  if (o && typeof o === "object") Object.values(o).forEach(deepFreeze);
  return Object.freeze(o);
};

function prepareSettings(
  theme: string | undefined,
  count = 1,
  variations = 1,
  composition?: Composition,
  codex: CodexSelection = {},
  images?: ImageModelAssignment,
  promptEvolution = false,
  poseSelection: PoseMode = "free",
  depth: DepthMode = "off",
  collectionFormat: CollectionFormat = resolveCollectionFormat(undefined, directorMode()),
  resolutionProfile: ResolutionProfile = "standard",
  enhanced = false,
  useMemory = !enhanced,
  requireReference = false,
  artDirection: ArtDirection | undefined = undefined,
  referenceLibrary = true,
  order?: { image?: Buffer },
  contentMode: ContentMode = "character",
  poseControl?:Control,
  premium=false,
  enhancement?:{profile:Profile;policy:Policy},
  recovery?:Recovery,
) {
  if (parseContentMode(contentMode) === "scenery") {
    if (order || composition || poseSelection !== "free" || depth !== "off" || promptEvolution)
      throw new RunError("INVALID_GENERATION_SETTINGS","Настройки персонажей недоступны для локаций",400);
    artDirection = sceneryRequirements({collectionFormat,artDirection}).direction;
  } else artDirection ??= "character";
  const imageModels: ImageModelAssignment = images ?? { mode: "auto", models: autoMix(MAX_FRAMES) as ImageModelId[] };
  if(poseControl!==undefined) {
    try {
      if(!enabled()) atFrame(0,"Pose Control выключен.");
      const wall=poseControl.profile==="mobile" || poseControl.profile==="desktop";
      const expected=wall?(poseControl.profile==="mobile"?"wallpaper":"desktop"):"standard";
      if(order || contentMode!=="character" || resolutionProfile!==expected || poseSelection!=="free" || depth!=="off")
        atFrame(0,"Уточните профиль коллекции и отключите текстовый каталог и Depth.");
      if(wall)poseControl={...poseControl,native:!premium};
      checkControl(catalog(),poseControl,imageModels.models,features().wallpapers,features().research&&features().refined);
      const scenes=compileScenes(theme??"",{count:imageModels.models.length,composition,collectionFormat});
      poseControl.rows.forEach((r,i)=>{
        const c=r.choice!;
        const p=lookupPose(catalog(),c.pose)!;
        conflict(p.category,theme??"",i,framing(c)!=="full_body",scenes.resolved[i]);
      });
      composition=stagedComposition(poseControl,composition,scenes.resolved);
    } catch(e) {throw new RunError("INVALID_GENERATION_SETTINGS",(e as Error).message,400);}
  }
  const sceneryPremium = premium && contentMode === "scenery" && resolutionProfile === "desktop";
  if (sceneryPremium && (!enhancement || !imageModels.models.every(m => m === "crimson-oath-v03")))
    throw new RunError("INVALID_GENERATION_SETTINGS","Для Desktop Scenery Premium выберите Crimson Oath v0.3 для всех сцен и профиль Gentle или Balanced.",400);
  if(premium && (!qualityEnabled()||(!poseControl && !sceneryPremium)))throw new RunError("INVALID_GENERATION_SETTINGS","Premium требует совместимого первого прохода Pose Studio.",400);
  if(premium&&enhancement){
    profileSettings(enhancement.profile);
    if(!["always","skip","defer","warn"].includes(enhancement.policy))throw Error("Проверьте политику Premium");
  }
  if(recovery!==undefined){
    try{
      recovery=recoveryPlan(recovery,!!poseControl&&features().recovery&&features().checks);
      if(recovery.afterPass&&(!premium||enhancement?.policy!=="defer"))throw Error("Для Premium после повтора включите строгую проверку.");
    }
    catch(e){throw new RunError("INVALID_GENERATION_SETTINGS",(e as Error).message,400)}
  }
  const settings: RunSettings = deepFreeze(
    structuredClone({ ...(recovery?{recovery}:{}), ...(premium?{premium,...(enhancement?{enhancement}:{})}:{}), ...(poseControl?{poseControl}:{}), contentMode, enhanced, requireReference, artDirection, referenceLibrary, creativeMemory: useMemory, collectionFormat, resolutionProfile, theme, collections: count, frames: imageModels.models.length, variations, imageModels, composition, codex, promptEvolution, poseSelection, depth }),
  );
  return {settings,order,total:settings.frames * variations * count};
}

function noTaste(format: CollectionFormat): Awaited<ReturnType<typeof tasteContext>> {
  return {enabled:false,built:false,reason:"disabled",format,selected:[],text:"",error:undefined};
}

function sceneryProfile(cfg: RunSettings) {
  return cfg.contentMode === "scenery" && cfg.resolutionProfile === "desktop" && cfg.premium
    ? cfg.enhancement?.profile : undefined;
}

function resolveRun(cfg: RunSettings, order: boolean, graph: Graph) {
  const {collectionFormat,theme,frames} = cfg;
  const director = order || cfg.contentMode === "scenery" ? "freedom" : directorMode();
  const enhanced = director === "freedom" && cfg.enhanced === true;
  const requireReference = enhanced && cfg.requireReference === true;
  const scenes = cfg.contentMode === "scenery" ? undefined : compileScenes(theme ?? "", { count:frames, composition:cfg.composition, collectionFormat:order ? "same-heroine" : collectionFormat });
  const resolved = scenes && (cfg.composition || scenes.resolved.some(s => Object.keys(s).length)) ? scenes.resolved : null;
  const baseGraph = cfg.poseControl ? poseBase(graph,cfg.poseControl.profile,cfg.poseControl.native) : withResolution(graph, cfg.resolutionProfile, !!sceneryProfile(cfg));
  const [width, height] = graphImageSize(baseGraph) ?? [];
  const resolution = { ...(sceneryProfile(cfg) ? {sceneryPremium:sceneryProfile(cfg)} : {}), ...(cfg.contentMode === "scenery" ? { contentMode:cfg.contentMode } : {}), resolutionProfile: cfg.resolutionProfile, width, height };
  const libraryEnabled = enhanced && (cfg.referenceLibrary !== false || (!scenes && requireReference));
  return { director, enhanced, requireReference, scenes, resolved, baseGraph, resolution, libraryEnabled };
}

/** Runs at most one batch at a time, in the background. Nothing is ever resumed or resubmitted automatically. */
export class AutopilotRunner {
  private busy = false;
  private planning?: AbortController;
  state: RunState = idle();

  constructor(private readonly deps: RunnerDeps) {}

  get active(): boolean {
    return this.busy;
  }

  /** Stop only our batch at a submission boundary. Never interrupt the shared ComfyUI queue. */
  cancel(id: string): boolean {
    const s = this.state;
    if (!this.busy || !id || s.runId !== id || s.regeneration || (s.status !== "planning" && s.status !== "generating")) return false;
    this.state = { ...s, cancelRequested: true };
    this.planning?.abort();
    return true;
  }

  private checkCancellation() {
    if (this.state.cancelRequested) throw new RunCancelled("Batch cancelled by user");
  }

  private progress(standard:number,base:number,skipped=0){
    return (file:string,state:string,completed:number)=>{
      const premium=base+completed;
      this.state={...this.state,done:standard+premium,passes:{standard,premium:premium-skipped,...(skipped?{skipped}:{}),stage:"Premium ×2",file,state}};
    };
  }

  async premium(id:string,files:string[],release?:string,key?:string,profile?:import('./premiumGroups.ts').Profile){
    if(this.busy)throw Error("Очередь уже занята");
    this.busy=true;
    const total=new Set(files).size;
    this.state={...idle(),runId:"premium-"+Date.now(),startedAt:new Date().toISOString(),collectionId:id,collection:1,frames:total,status:"generating",title:"Premium ×2",total,passes:{standard:0,premium:0,stage:"Premium ×2"}};
    try {
      await improve(this.deps.client,this.deps.collectionsDir,id,files,()=>this.checkCancellation(),this.progress(0,0),release,key,profile);
      this.state={...this.state,status:"completed",done:total,finishedAt:new Date().toISOString()};
    } catch(e){
      this.state={...this.state,status:e instanceof RunCancelled?"cancelled":"failed",errorCode:runErrorCode(e),finishedAt:new Date().toISOString(),error:(e as Error).message};
      throw e;
    } finally { this.busy=false; }
  }

  /** `images` defaults to 4 frames, assigned by the shared Auto Mix catalog. */
  async start(...args: Parameters<typeof prepareSettings>): Promise<RunState> {
    const {settings,order,total} = prepareSettings(...args);
    const { collections: count, variations, poseSelection, depth, theme, collectionFormat } = settings;
    if (settings.resolutionProfile === "desktop") {
      try { withResolution(this.deps.baseGraph, settings.resolutionProfile, !!sceneryProfile(settings)); }
      catch (e) { throw new RunError("INVALID_GENERATION_SETTINGS", (e as Error).message, 400); }
    }
    if (this.deps.replaySeeds && (count!==1 || variations!==1))
      throw new RunError("INVALID_GENERATION_SETTINGS", "Seed replay requires one collection and one variant", 400);
    if (depth === "auto" && poseSelection !== "auto") throw new RunError("INVALID_GENERATION_SETTINGS", 'depth conditioning needs poseSelection "auto"', 400);
    if (this.busy) throw new RunError("ALREADY_RUNNING", "An Autopilot run is already in progress", 409);
    this.busy = true; // synchronous lock: a concurrent second call cannot pass this line
    try {
      await this.deps.client.systemStats();
    } catch (e) {
      this.busy = false;
      throw new RunError("COMFY_UNREACHABLE", `ComfyUI is not reachable: ${(e as Error).message}. Start ComfyUI and try again.`, 503);
    }
    this.state = {
      ...idle(),
      status: "planning",
      codex: settings.codex,
      collectionFormat,
      theme,
      total:settings.premium?total*2:total,
      ...(settings.premium?{passes:{stage:"Standard",standard:0,premium:0}}:{}),
      collections: count,
      frames: settings.frames,
      variations,
      imageModels: settings.imageModels,
      ...(poseSelection === "auto" ? { poseSelection } : {}),
      ...(depth === "auto" ? { depth: { mode: "auto" as const } } : {}),
      startedAt: new Date().toISOString(),
    };
    void this.execute(settings, order)
      .catch((e) => {
        this.state = { ...this.state, status: (settings.premium||settings.recovery) && e instanceof RunCancelled?"cancelled":"failed", error: (e as Error).message, errorCode: runErrorCode(e), finishedAt: new Date().toISOString() };
      })
      .finally(() => {
        this.busy = false;
      });
    return this.state;
  }

  /**
   * NS-017: creates ONE new variant of one frame from the saved graph of `sourceVariant`. Uses the same lock as start(): while a
   * batch or another regeneration runs this throws ALREADY_RUNNING (409). No Codex. Validation and the reservation of the new
   * slot in collection.json finish before this returns; the generation itself runs in the background.
   */
  async startRegeneration(req: { collectionId: string; frame: unknown; sourceVariant: unknown; positive?: unknown; depth?: unknown }): Promise<RunState> {
    if (this.busy) throw new RunError("ALREADY_RUNNING", "A generation is already in progress", 409);
    this.busy = true; // synchronous lock, shared with start()
    try {
      const { collectionsDir, log } = this.deps;
      const id = req.collectionId;
      const frame = parseFrame(req.frame, await frameCountOf(collectionsDir, id));
      const sourceVariant = parseVariant(req.sourceVariant, "sourceVariant");
      const positive = parsePositive(req.positive);
      let choice: DepthChoice | undefined;
      try {
        choice = parseDepthChoice(req.depth);
      } catch (e) {
        throw new RegenError("INVALID_REQUEST", (e as Error).message, 400);
      }
      const src = await loadSource(collectionsDir, id, frame, sourceVariant);
      if (src.sceneryPremium && !qualityEnabled())
        throw new RegenError("INVALID_REQUEST", "Для повтора этой локации включите Premium.", 400);
      try {
        await this.deps.client.systemStats();
      } catch (e) {
        throw new RunError("COMFY_UNREACHABLE", `ComfyUI is not reachable: ${(e as Error).message}. Start ComfyUI and try again.`, 503);
      }
      if (src.poseControl || Object.values(src.graph).some(n=>n.class_type===node)) {
        try {
          if (!enabled() || !src.poseControl) throw Error("Нет снимка или Pose Control выключен.");
          verifyGraph(src.graph,src.poseControl);
          const item=await restoreMap(join(collectionsDir,id),src.poseControl);
          // Legacy collections may predate the snapshot field. Never require a live catalog on replay.
          const shot=item.snapshot.framing ?? src.requirements.framing;
          if (shot || positive!==undefined && positive!==src.positive)
            conflict(item.snapshot.family,positive??src.positive,frame-1,shot!=="full_body" && shot!=="wide_environmental_composition");
          await dependencies(this.deps.client,item.snapshot);
          await upload(this.deps.client,item);
          src.graph.map.inputs.image=item.snapshot.image;
          src.poseControl=item.snapshot;
          await checkJob(this.deps.client,src.graph);
        } catch(e) {throw new RegenError("INVALID_REQUEST","Кадр "+frame+". "+(e as Error).message,400);}
      }
      // NS-027: keep/drop the source's depth map is settled BEFORE the new slot is reserved (a conflict reserves nothing).
      const depth = await prepareRegenDepth({ src, positive, choice, client: this.deps.client, depthDir: this.deps.depthDir ?? DEPTH_DIR, poseCatalogPath: this.deps.poseCatalogPath });
      const r = await reserve(collectionsDir, id, src, positive, depth);
      this.state = {
        ...idle(),
        status: "generating",
        collectionId: id,
        collection: 1,
        collections: 1,
        frames: 1,
        variations: 1,
        total: src.sceneryPremium ? 2 : 1,
        currentFrame: frame,
        regeneration: { collectionId: id, frame, variant: r.variant, sourceVariant },
        startedAt: new Date().toISOString(),
      };
      void runRegeneration({ r, client: this.deps.client, log })
        .then(async record => {
          if (src.sceneryPremium) {
            this.state = { ...this.state, done: 1, title: "Premium ×2" };
            await improve(this.deps.client, collectionsDir, id, [record.png!],
              () => this.checkCancellation(), undefined, undefined, undefined, src.sceneryPremium);
          }
          this.state = { ...this.state, status: "completed", done: this.state.total, currentFrame: undefined, finishedAt: new Date().toISOString() };
        })
        .catch((e) => {
          this.state = { ...this.state, status: "failed", error: (e as Error).message, errorCode: runErrorCode(e), currentFrame: undefined, finishedAt: new Date().toISOString() };
        })
        .finally(() => {
          this.busy = false;
        });
      return this.state;
    } catch (e) {
      this.busy = false;
      throw e;
    }
  }

  /**
   * NS-031: repairs a painted area of ONE finished image as a new variant (Inpainting v2). Same lock as start() and regeneration.
   * Everything that can be checked without ComfyUI (request, mask, model, processing area) and the ComfyUI environment (nodes, mask
   * input, adapter, model files) is checked BEFORE the slot is reserved; the generation itself runs in the background, once.
   */
  async startRepair(req: { collectionId: string; frame: unknown; body: unknown }): Promise<RunState> {
    if (this.busy) throw new RunError("ALREADY_RUNNING", "A generation is already in progress", 409);
    this.busy = true; // synchronous lock, shared with start() and startRegeneration()
    try {
      const { collectionsDir, log } = this.deps;
      const id = req.collectionId;
      const frame = parseFrame(req.frame, await frameCountOf(collectionsDir, id));
      const r0 = parseRepairRequest(req.body);
      const src = await loadRepairSource(collectionsDir, id, frame, r0.sourceVariant);
      const masks = buildMasks(await decodeMask(r0.mask, src.width, src.height), src.width, src.height);
      const crop = planCrop(masks.bbox, src.width, src.height, r0.region);
      const client = this.deps.client;
      if (!client.objectInfo || !client.uploadImage) throw new RegenError("REPAIR_UNAVAILABLE", "the ComfyUI client cannot list nodes or upload images", 409);
      try {
        await client.systemStats();
      } catch (e) {
        throw new RunError("COMFY_UNREACHABLE", `ComfyUI is not reachable: ${(e as Error).message}. Start ComfyUI and try again.`, 503);
      }
      const env = await repairEnvironment(client, src.base);
      if (env.error) throw new RunError("COMFY_UNREACHABLE", `ComfyUI is not reachable: ${env.error}. Start ComfyUI and try again.`, 503);
      if (env.problems.length) throw new RegenError("REPAIR_UNAVAILABLE", `${env.problems.join("; ")}${env.nodes && env.maskInput && !env.adapter ? `\n${repairInstructions()}` : ""}`, 409);
      const r = await reserveRepair(collectionsDir, id, src, r0, masks, crop);
      this.state = {
        ...idle(),
        status: "generating",
        collectionId: id,
        collection: 1,
        collections: 1,
        frames: 1,
        variations: 1,
        total: 1,
        currentFrame: frame,
        regeneration: { collectionId: id, frame, variant: r.variant, sourceVariant: src.variant, repair: true },
        startedAt: new Date().toISOString(),
      };
      void runRepair({ r, client: client as never, log })
        .then(() => {
          this.state = { ...this.state, status: "completed", done: 1, currentFrame: undefined, finishedAt: new Date().toISOString() };
        })
        .catch((e) => {
          this.state = { ...this.state, status: "failed", error: (e as Error).message, errorCode: runErrorCode(e), currentFrame: undefined, finishedAt: new Date().toISOString() };
        })
        .finally(() => {
          this.busy = false;
        });
      return this.state;
    } catch (e) {
      this.busy = false;
      throw e;
    }
  }

  private localDepth() {
    let lib: LibraryResult;
    try {
      lib = loadDepthLibrary(this.deps.depthDir ?? DEPTH_DIR, loadPoseCatalog(this.deps.poseCatalogPath));
    } catch (e) {
      lib = { ok: false, error: (e as Error).message };
    }
    return lib;
  }

  /** NS-027: loads the library and asks ComfyUI (once) whether the Depth nodes and the adapter are there. Never throws. */
  private async prepareDepth(generation: Generation, batch: { depth: unknown }): Promise<DepthRun> {
    const lib = this.localDepth();
    const env = lib.ok ? await depthEnvironment(this.deps.client, lib.library.adapter.file) : null;
    generation.depth = { mode: "auto", libraryVersion: lib.ok ? lib.library.version : null };
    const warning = !lib.ok ? lib.error
      : env?.error ? `Не удалось получить список нод ComfyUI. ${env.error}`
      : !env?.nodes ? "В ComfyUI нет необходимых нод Anima LLLite."
      : !env.adapter ? adapterInstructions(lib.library) : undefined;
    batch.depth = {
      mode: "auto",
      library: lib.ok
        ? { available: true, version: lib.library.version, adapter: lib.library.adapter.file, maps: lib.library.maps.map((m) => ({ id: m.id, poseId: m.poseId, status: m.status, sha256: m.sha256 })), excluded: lib.library.excluded }
        : { available: false, error: lib.error },
      environment: env && { ...env, check: "listed-by-comfyui" },
      collections: [],
    };
    this.state = { ...this.state, depth: { mode: "auto", ...(warning ? { warning } : {}) } };
    return { lib, env, uploads: new Map() };
  }

  /**
   * NS-027: one decision per plan frame (shared by its seed variants). A map is uploaded once per run, before any job that uses it is
   * submitted; any problem up to that point means text-only generation for that frame, with the reason recorded.
   */
  private async decideDepth(plan: PromptPlan, req: Resolved, run: DepthRun, baseGraph: Graph): Promise<FrameDepth> {
    const out: FrameDepth = new Map();
    for (const f of plan.frames) {
      const probe = applyParams(baseGraph, { positive: f.positive, seed: 0, unet: MODELS[f.model] });
      const d = decideFrame({ poseId: f.poseId, model: f.model, positive: f.positive, requirements: req[f.frame - 1] ?? {}, graph: probe }, run.lib, run.env);
      if (!d.ok || !run.lib.ok) {
        out.set(f.frame, { conditioning: d.ok ? textRecord("library-unavailable") : textRecord(d.reason, d.detail) });
        continue;
      }
      const lib = run.lib.library;
      let image = run.uploads.get(d.entry.id);
      if (image === undefined) {
        try {
          image = await uploadMap(this.deps.client, lib, d.entry);
        } catch (e) {
          image = e as Error;
        }
        run.uploads.set(d.entry.id, image);
      }
      if (image instanceof Error) {
        out.set(f.frame, { conditioning: textRecord(image instanceof MapIdentityError ? "map-unverified" : "upload-failed", image.message) });
        continue;
      }
      out.set(f.frame, {
        conditioning: appliedRecord(lib, d.entry, f.poseId!, f.model, image),
        params: { image, adapter: lib.adapter.file, strength: d.entry.depth.strength, startPercent: d.entry.depth.startPercent, endPercent: d.entry.depth.endPercent },
      });
    }
    return out;
  }

  private async preferences(cfg: RunSettings, {scenes,enhanced}: ReturnType<typeof resolveRun>, taste: Awaited<ReturnType<typeof tasteContext>>) {
    const {collectionsDir,batchesDir} = this.deps;
    const {promptEvolution} = cfg;
    const evo: { enabled: boolean; applied: boolean; reason?: string; error?: string } = { enabled: promptEvolution, applied: false };
    let preferences = taste.text;
    // Never reintroduce excluded or stale observations via the legacy path.
    if (taste.enabled !== false && promptEvolution) evo.reason = "Профиль вкуса заменяет Prompt Evolution";
    let ctx: Awaited<ReturnType<typeof buildPreferenceContext>> | null = null;
    if (scenes && promptEvolution && taste.enabled === false) {
      try {
        ctx = await (this.deps.preferenceContext ?? buildPreferenceContext)(collectionsDir, undefined, enhanced, batchesDir);
        preferences = plannerHints(ctx.text, scenes.guidance);
        evo.applied = preferences.length > 0;
        if (!evo.applied) evo.reason = ctx.memory.status === "empty" ? "no ratings yet" : "not enough consistent data yet";
      } catch (e) {
        evo.error = (e as Error).message;
        evo.reason = "the preference memory could not be built; generation continues without it";
      }
    }
    return {evo,preferences,ctx};
  }

  private async memory(cfg: RunSettings, order: boolean, {director,enhanced}: ReturnType<typeof resolveRun>, preview = false) {
    const {collectionsDir,batchesDir} = this.deps;
    const {theme,collectionFormat} = cfg;
    const thematic = collectionFormat === "thematic";
    if (cfg.contentMode === "scenery") {
      const recent = cfg.creativeMemory === false ? [] : (await planningHistory(collectionsDir,20,batchesDir,"scenery")).collections;
      const memory = sceneryMemory(recent);
      const state: GenerationPreview["memory"] = cfg.creativeMemory === false ? "off" : memory.text ? "recent" : "empty";
      return { recent, history:memory.text, memory, state };
    }
    const skipped = !order && themeSkipsMemory(theme,enhanced,thematic);
    // Launch also needs recent plans for pose selection. A summary never samples poses.
    const omit = order && !cfg.creativeMemory || preview && director !== "classic" && (!cfg.creativeMemory || skipped);
    const recent = omit ? [] : (await planningHistory(collectionsDir,20,batchesDir)).collections;
    if (director === "classic") return {recent, history:await loadVisualHistory(collectionsDir,recent), state:"classic" as const};
    const memory = cfg.creativeMemory === false ? {ids:[],text:""} : order ? await shotMemory(collectionsDir,recent)
      : await creativeMemory(collectionsDir,recent,theme,enhanced,thematic);
    const state: GenerationPreview["memory"] = cfg.creativeMemory === false ? "off"
      : skipped ? "theme" : !memory.text ? "empty" : order ? "shots" : "recent";
    return {recent, history:memory.text, memory, state};
  }

  async preview(...args: Parameters<typeof prepareSettings>): Promise<GenerationPreview> {
    const {settings:cfg,order,total} = prepareSettings(...args);
    const run = resolveRun(cfg,!!order,this.deps.baseGraph);
    const {scenes,enhanced,director,requireReference} = run;
    const {collectionsDir,batchesDir} = this.deps;
    const taste = scenes ? await tasteContext(collectionsDir,cfg.collectionFormat,batchesDir,scenes.guidance,false) : noTaste(cfg.collectionFormat);
    const {evo} = await this.preferences(cfg,run,taste);
    const memory = await this.memory(cfg,!!order,run,true);
    const depth = cfg.depth === "auto" ? this.localDepth() : null;
    const compatible = depth?.ok && depth.library.maps.some(map =>
      map.status === "verified" && map.size[0] === run.resolution.width && map.size[1] === run.resolution.height && cfg.imageModels.models.some(id => map.models.includes(id)));
    const frames = scenes ? scenes.frames.map(scene => describeScene(scene, cfg.imageModels.models[scene.frame-1], cfg.composition))
      : cfg.imageModels.models.map((model,i)=>({frame:i+1,model,fields:[],notes:[],conflict:false}));
    return {
      contentMode:cfg.contentMode, total, collections:cfg.collections, variations:cfg.variations, size:graphImageSize(run.baseGraph),
      custom:!!order, format:cfg.collectionFormat, mode:enhanced ? "enhanced" : director,
      direction:director === "classic" ? undefined : cfg.artDirection,
      library:run.libraryEnabled, requireReference,
      poses:cfg.poseSelection, depth:!depth ? "off" : compatible ? "conditional" : "unavailable",
      memory:memory.state, taste:taste.enabled === false ? "off" : taste.reason === "error" ? "error" : taste.text ? "used" : "empty",
      evolution:order ? "custom" : !evo.enabled ? "off" : taste.enabled !== false ? "profile" : evo.error ? "error" : evo.applied ? "used" : "empty",
      negative:resolveNegative(scenes?.contract.negativePolicy,undefined,cfg.contentMode).source,
      frames, explicitCast: !!scenes && scenes.frames.some(f => f.decisions.cast?.source !== "default" || !!f.decisions.order?.value),
    };
  }

  private async execute(cfg: RunSettings, order?: { image?: Buffer }) {
    const budget={remaining:cfg.recovery?.budget??0};
    let deferred=0;
    const { collectionFormat, theme, collections: count, frames, variations, imageModels, codex: sel, promptEvolution, poseSelection, depth } = cfg;
    const { collectionsDir, batchesDir, log } = this.deps;
    const run = resolveRun(cfg,!!order,this.deps.baseGraph);
    const {director,enhanced,requireReference,scenes,resolved,baseGraph,resolution} = run;
    const generation: Generation = { theme: theme ?? null, imageModels, composition: resolved, ...resolution };
    if (order) generation.customCollection = true;
    // The run record exists BEFORE Codex is called, so a failed planning step is still in the history.
    const batchDir = join(batchesDir, `${new Date().toISOString().slice(0, 10)}-${Date.now().toString(36)}`);
    // Expose the ID synchronously in the 202 response, before the first status poll.
    this.state = { ...this.state, runId: basename(batchDir) };
    await mkdir(batchDir, { recursive: true });
    const codexMeta: { seconds?: number; tokens: unknown; model: string | null; reasoningEffort: string | null } = {
      tokens: null,
      model: sel.model ?? null,
      reasoningEffort: sel.reasoningEffort ?? null,
    };
    const batch = {
      ...(cfg.recovery?{recovery:cfg.recovery}:{}),
      ...(cfg.premium?{enhancement:cfg.enhancement??{policy:"warn",profile:"balanced"}}:{}),
      ...(order ? { customCollection: true, hasReference: !!order.image } : {}),
      ...resolution,
      director,
      planningMode: enhanced ? "enhanced" : director,
      artDirection: director === "classic" ? null : cfg.artDirection ?? "character",
      referenceLibrary: { enabled: run.libraryEnabled, version: libraryVersion,
        categories: [] as string[], count: 0, seed: null as number | null },
      contextChars: 0, instructionChars: 0,
      cleanFace: !!scenes,
      skills: enhanced ? { ...skillVersion, requireReference, requested: true, available: false, suppliedTopics: [] as string[], deliveredTopics: [] as string[] } : null,
      personalization: { memoryEnabled: cfg.creativeMemory !== false, memoryApplied: false, tasteApplied: false },
      poseMode: poseSelection,
      ...(cfg.poseControl?{poseControl:cfg.poseControl}:{}),
      collectionFormat,
      createdAt: this.state.startedAt!,
      finishedAt: undefined as string | undefined,
      theme: theme ?? null,
      count,
      frames,
      variations,
      imageModels,
      composition: resolved, // what was requested per frame (after inheritance)
      promptEvolution: { enabled: promptEvolution, applied: false },
      status: "running" as "running" | "done" | "failed" | "cancelled",
      codex: codexMeta,
      collectionIds: [] as string[],
      error: undefined as string | undefined,
      errorCode: undefined as ErrorCode | undefined,
      plans: [] as unknown[],
      poseSelection: undefined as PoseSelection | undefined,
      depth: undefined as unknown,
    };
    const saveBatch = () => writeAtomic(join(batchDir, "batch-plan.json"), JSON.stringify(batch, null, 2));
    try {
      await saveBatch();
      this.checkCancellation();

      const control=cfg.poseControl;
      const maps=control && await prepareMaps(control,()=>this.checkCancellation());
      if(maps) {
        try {await dependencies(this.deps.client,maps[0].snapshot);}
        catch(e) {atFrame(0,(e as Error).message);}
      }
      // NS-020: Preference Memory is built by local code only (no Codex). If that fails the run goes on WITHOUT it and says so
      // (state.evolution + the snapshot); it never pretends to have been applied.
      const taste = scenes ? await tasteContext(collectionsDir, collectionFormat, batchesDir, scenes.guidance) : noTaste(collectionFormat);
      await writeAtomic(join(batchDir, "taste-context.json"), JSON.stringify({ ...taste, planningSucceeded: false }, null, 2));
      batch.personalization.tasteApplied = !!taste.text;
      this.state = { ...this.state, taste };
      const {evo,preferences,ctx} = await this.preferences(cfg,run,taste);
      batch.promptEvolution = { enabled: evo.enabled, applied: evo.applied };
      this.state = { ...this.state, evolution: evo };
      // The snapshot of what this run used. Written once, before Codex is called, and never changed afterwards.
      await writeAtomic(
        join(batchDir, "preference-context.json"),
        JSON.stringify({ version: 1, createdAt: new Date().toISOString(), enabled: evo.enabled, applied: evo.applied, reason: evo.reason, error: evo.error, memory: ctx?.memory ?? null, text: ctx ? preferences : "", taste }, null, 2),
      );
      await saveBatch();

      const {recent,history,memory} = await this.memory(cfg,!!order,run);
      const avoid = director === "classic" ? recent.map(c => c.title) : [];
      if (memory) {
        batch.personalization.memoryApplied = !!memory.text;
        await saveCreativeMemory(batchDir, memory);
      }

      // NS-026: the pose sample is chosen locally and goes into the SAME single Codex request. Free mode skips all of this.
      let poses: BatchOptions["poses"];
      if (poseSelection === "auto") {
        const catalog = loadPoseCatalog(this.deps.poseCatalogPath);
        const plans: unknown[] = [];
        for (const c of recent.slice(0, RECENT_POSE_COLLECTIONS)) {
          try {
            plans.push(JSON.parse(await readFile(join(collectionsDir, c.id, "prompt-plan.json"), "utf8")));
          } catch {
            /* no readable plan: it counts for nothing */
          }
        }
        const seed = this.deps.poseSeed?.() ?? randomInt(0, 2 ** 31);
        const used = countPoseUses(plans);
        const cautious = !enhanced && anatomyCaution(ctx?.memory);
        if (!scenes) throw new Error("Missing pose requirements");
        const req = scenes.resolved;
        const sample = selectPoses({ catalog, resolved: req, frames, collections: count, seed, recent: used, cautious });
        const offer = poseOffer(sample,catalog.version,enhanced,req);
        // View order of recent collections (catalog AND free frames) -> a soft hint; an explicit last-frame view requirement wins.
        const views = viewHistory(plans, VIEW_HISTORY_COLLECTIONS);
        const note = enhanced ? { text: "", finalSuggestions: [] } : viewNote(views, offer.listed, req[frames - 1]);
        poses = { catalogVersion: catalog.version, sample, offer, ...(note.text ? { note: note.text } : {}) };
        batch.poseSelection = {
          mode: "auto", catalogVersion: catalog.version, seed, sample: offer.ids, recent: used, cautious,
          frames: offer.frames,
          views: { ...views, finalSuggestions: note.finalSuggestions },
        };
        generation.pose = { mode: "auto", catalogVersion: catalog.version };
        await saveBatch(); // the sample is on disk before Codex sees it
      }
      // NS-027: the library and ComfyUI's Depth support are checked before Codex (and recorded), but change nothing in its request.
      const depthRun = depth === "auto" ? await this.prepareDepth(generation, batch) : undefined;
      if (depthRun) await saveBatch();

      this.checkCancellation();
      this.planning = new AbortController();
      let r: BatchResult;
      try {
        r = await this.deps.plan({
          ...(control?{staging:direction(control)}:{}),
          signal: this.planning.signal,
          onAttempt: async ({ ms, tokens }) => {
            codexMeta.seconds = ms / 1000;
            codexMeta.tokens = tokens;
            await saveBatch();
          },
          ...(order ? { order: { ...order, shotHistory: history, taste: preferences } } : {}),
          contentMode:cfg.contentMode, director, artDirection: cfg.artDirection, resolutionProfile: cfg.resolutionProfile,
          ...(enhanced ? { enhanced, requireReference, referenceLibrary: cfg.referenceLibrary } : {}),
          onContext: async context => {
            const lib = context.library;
            batch.contextChars = context.prompt.length;
            batch.instructionChars = context.instructionChars;
            if (lib) Object.assign(batch.referenceLibrary, { categories: Object.keys(lib.categories), count: lib.count, seed: lib.seed });
            await writeAtomic(join(batchDir, "planning-context.json"), JSON.stringify(context, null, 2));
            await saveBatch();
          },
          collectionFormat, theme, avoid, count, scenes, composition:cfg.composition, models: imageModels.models,
          model: sel.model, reasoningEffort: sel.reasoningEffort,
          ...(!order && preferences ? { preferences } : {}), ...(!order && history ? { history } : {}), ...(poses ? { poses } : {}),
        }); // all plans are validated before any GPU work
      } catch (error) {
        this.checkCancellation();
        throw error;
      } finally {
        this.planning = undefined;
      }
      if (batch.skills) {
        batch.skills.available = true;
        batch.skills.deliveredTopics = r.deliveredTopics ?? [];
        batch.skills.suppliedTopics = r.suppliedTopics ?? [];
        if (!scenes) {
          batch.referenceLibrary.categories = batch.skills.suppliedTopics;
          batch.referenceLibrary.count = batch.skills.suppliedTopics.length;
        }
      }
      codexMeta.seconds = r.ms / 1000;
      codexMeta.tokens = r.tokens;
      this.checkCancellation();
      if (requireReference && !batch.skills?.suppliedTopics.length && !batch.skills?.deliveredTopics.length) {
        throw new CodexError("Missing required Anima reference result", "CODEX_REFERENCE_MISSING");
      }
      await writeAtomic(join(batchDir, "taste-context.json"), JSON.stringify({ ...taste, planningSucceeded: true }, null, 2));
      // Keep the validated plan identity (frame snapshots are keyed by it).
      for (const plan of r.plans) {
        if (parseContentMode(plan.contentMode) !== parseContentMode(cfg.contentMode))
          throw new CodexError("Content mode mismatch","CODEX_INVALID_JSON");
        plan.resolutionProfile = cfg.resolutionProfile;
      }
      if(control && r.plans.length!==count) atFrame(0,"Неверное число коллекций.");
      const stagingAudit:unknown[]=[];
      const prepared = maps && control && r.plans.map(plan=>{
        if(plan.frames.length!==frames) atFrame(0,"Неверное число сцен или коллекций.");
        plan.frames.forEach((f,i)=>{
          const s=maps[i].snapshot;
          if(f.frame!==i+1 || f.sceneId!==s.scene.id || f.model!==imageModels.models[i])
            atFrame(i,"План изменил порядок сцен или модель.");
          const cleaned=reconcileStaging(f.positive,control.profile,s.scene.choice?.x);
          if(cleaned.changes.length){
            if(!cleaned.positive)atFrame(i,"Не осталось художественного описания");
            stagingAudit.push({title:plan.concept.title,frame:f.frame,changes:cleaned.changes});
            f.positive=cleaned.positive;
          }
          conflict(s.family,f.positive,i,s.framing!=="full_body");
        });
        return buildJobs(plan,baseGraph,slugify(plan.concept.title),variations,undefined,undefined,this.deps.replaySeeds);
      });
      if(features().checks && collectionFormat==="same-heroine" && cfg.contentMode!=="scenery"){
        const audits=r.plans.map(plan=>({title:plan.concept.title,...identityAudit(plan.frames)}));
        await writeAtomic(join(batchDir,"identity-audit.json"),JSON.stringify(audits,null,2));
      }
      if(stagingAudit.length)await writeAtomic(join(batchDir,"staging-audit.json"),JSON.stringify(stagingAudit,null,2));
      if(maps && prepared) {
        const uploaded=new Map<string,string>();
        for(const [i,item] of maps.entries()) {
          this.checkCancellation();
          try {
            const s=item.snapshot;
            const name=uploaded.get(s.sha);
            if(name) s.image=name;
            else {
              await upload(this.deps.client,item);
              if([...uploaded.values()].includes(s.image)) throw Error("ComfyUI вернул одно имя для разных карт.");
              uploaded.set(s.sha,s.image);
            }
            const jobs=prepared.flat().filter(j=>j.frame===i+1);
            for(const job of jobs) {
              job.graph=attach(job.graph,s);
              job.poseControl=s;
              job.controlMap=item.png;
            }
            await checkJob(this.deps.client,jobs[0].graph);
          } catch(e) { atFrame(i,(e as Error).message); }
        }
      }
      batch.plans = r.plans;
      this.state = { ...this.state, titles: r.plans.map(p => titleOf(p.concept)) };
      await saveBatch();

      for (const [i, plan] of r.plans.entries()) {
        this.checkCancellation();
        const slug = slugify(plan.concept.title);
        const id = `${new Date().toISOString().slice(0, 10)}-${slug}-${Date.now().toString(36)}`;
        const base = i * frames * variations;
        this.state = { ...this.state, status: "generating", collectionId: id, manifestReady: false, title: titleOf(plan.concept), collection: i + 1, currentFrame: undefined };
        batch.collectionIds.push(id);
        await saveBatch();
        const frameDepth = depthRun && scenes ? await this.decideDepth(plan, scenes.resolved, depthRun, baseGraph) : undefined;
        if (frameDepth) {
          (batch.depth as { collections: unknown[] }).collections.push({ collectionId: id, frames: [...frameDepth].map(([frame, d]) => ({ frame, ...d.conditioning })) });
          await saveBatch(); // the decisions are on disk before the first job of this collection is submitted
        }
        const sources=new Map<string,Source>();
        await runCollection({
          onGenerated:cfg.recovery?(file,graph,promptId,bytes,negative)=>sources.set(file,{graph,promptId,negative,sha:createHash("sha256").update(bytes).digest("hex")}):undefined,
          beforeSubmit: () => this.checkCancellation(),
          plan,
          jobs: prepared?.[i] ?? buildJobs(plan, baseGraph, slug, variations, poses?.catalogVersion, frameDepth, this.deps.replaySeeds),
          dir: join(collectionsDir, id),
          client: this.deps.client,
          codex: { ...codexMeta, seconds: r.ms / 1000 },
          generation,
          log,
          onProgress: (m: Manifest) => {
            const cur = m.frames.find((f) => f.status === "submitted");
            const standard=base + m.frames.filter(f=>f.status==="done").length;
            this.state = { ...this.state, manifestReady: true, done: standard+(cfg.premium?base:0), ...(cfg.premium?{passes:{stage:"Standard",standard,premium:base-deferred,skipped:deferred}}:{}), currentFrame: cur?.frame };
          },
        });
        if(cfg.premium||cfg.recovery){
          const c=await readCollection(collectionsDir,id);
          if(!c||!c.frames.every(f=>f.image))throw Error("Не все исходники готовы");
          this.state={...this.state,title:"Проверка качества",currentFrame:undefined,
            passes:{standard:base+frames*variations,premium:cfg.premium?base-deferred:0,skipped:deferred,stage:"Проверка качества"}};
          const {policy,profile}=cfg.enhancement??{policy:"warn",profile:"balanced"};
          const rows=(await reviewCollection(collectionsDir,c,!!cfg.premium)).map(row=>({...row,...assess(row.flags,policy)}));
          await saveQuality(qcPath(collectionsDir,id,"premium-check.json"),JSON.stringify({version:2,policy,profile,rows},null,2));
          let recovered=new Map<string,string>();
          if(cfg.recovery){
            if(cfg.recovery.mode!=="review")this.state={...this.state,title:"Восстановление",passes:{...this.state.passes!,stage:"Восстановление"}};
            const replacements=new Map<string,Buffer>();
            recovered=await recover(this.deps.client,join(collectionsDir,id),sources,cfg.recovery,budget,rows,cfg.resolutionProfile,()=>this.checkCancellation(),async(file,bytes)=>{
              replacements.set(file,bytes);
              const checks=await reviewCollection(collectionsDir,c,!!cfg.premium,replacements);
              const checked=checks.find(r=>r.file===file);
              if(!checked)throw Error("Нет отчёта повтора");
              if(checked.flags.length)replacements.delete(file);
              return checked;
            });
          }
          if(cfg.premium){
          this.state={...this.state,title:"Premium ×2"};
          const ready=rows.flatMap(row=>!row.skip?[row.file]:
            cfg.recovery?.afterPass && recovered.has(row.file)?[recovered.get(row.file)!]:[]);
          const skipped=rows.length-ready.length;
          deferred+=skipped;
          const report=this.progress(base+frames*variations,base+skipped,deferred);
          if(skipped)report(rows.find(row=>row.skip)!.file,"skipped",0);
          if(ready.length)await improve(this.deps.client,collectionsDir,id,ready,()=>this.checkCancellation(),report,undefined,undefined,profile);
          }
        }
        this.state = { ...this.state, finished: [...this.state.finished, id],
          ...(this.state.passes?{passes:{...this.state.passes,stage:deferred?"Отложено для проверки":"Обработка завершена",state:undefined,file:undefined}}:{}) };
      }
      batch.status = "done";
      batch.finishedAt = new Date().toISOString();
      await saveBatch();
      this.state = { ...this.state, status: "completed", currentFrame: undefined, done: this.state.total, finishedAt: batch.finishedAt };
    } catch (e) {
      batch.status = (cfg.premium||cfg.recovery) && e instanceof RunCancelled?"cancelled":"failed";
      batch.finishedAt = new Date().toISOString();
      batch.error = (e as Error).message;
      batch.errorCode = runErrorCode(e);
      // Persist failures from preparation, snapshot, planning AND generation. Preserve the original error if this also fails.
      try {
        await saveBatch();
      } catch (saveError) {
        log?.(`Could not save failed run status: ${(saveError as Error).message}`);
      }
      throw e; // stops the batch: no further collections, nothing resubmitted
    }
  }
}
