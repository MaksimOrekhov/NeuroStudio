import {retryReview} from "./recoveryReview.ts";
import {statistics} from "./qualityStats.ts";
import sharp from "sharp";
import {reviewCollection} from "./localQuality.ts";
import { variantDetails } from "./variantDetails.ts";
import { negativeHistory } from "./variantPrompts.ts";
import { publishing } from "./publishing.ts";
import { draftRoutes } from "./drafts.ts";
import { CUSTOM_FRAMES } from "../src/custom.ts";
import { decodeReference } from "./reference.ts";
import { resolveCollectionFormat, type CollectionFormat } from "../src/collectionFormat.ts";
import { isArtDirection } from "../src/artDirection.ts";
import { directorMode } from "../src/codex.ts";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import Fastify, { type FastifyReply } from "fastify";
import fastifyStatic from "@fastify/static";
import { ComfyClient, depthOf } from "../src/comfy.ts";
import { parseDepthMode, type DepthMode } from "../src/depth.ts";
import { DEPTH_DIR, adapterInstructions, depthEnvironment, loadDepthLibrary } from "../src/depthLibrary.ts";
import { loadPoseCatalog } from "../src/poses.ts";
import {readFile as readPremium} from "node:fs/promises";
import {features} from "../src/features.ts";
import {pending,type Profile} from "./premiumGroups.ts";
import {inspect,qualityEnabled,prefer,selection,verifiedRetryChoice,retryChoice} from "./premium.ts";
import { enabled as poseEnabled } from "../src/poseControl.ts";
import { planningHistory, type CollectionView, FeedbackError, ImageFeedbackError, ImageFeedbackFileError, SelectionError, setImageFeedback, listCollections, readCollection, safeImagePath, setFeedback, setSelection } from "./collections.ts";
import { ExportError, planExport, zipStream } from "./export.ts";
import { DesktopBridge } from "./desktopBridge.ts";
import { DesktopStore } from "./desktopExport.ts";
import { desktopMetadata } from "./desktopMetadata.ts";
import { desktopRoutes } from "./desktopRoutes.ts";
import { getThumbnail } from "./thumbs.ts";
import { parseComposition } from "../src/composition.ts";
import { loadCatalog, resolveSelection, CodexSelectionError, effortLabel, type Catalog } from "../src/codexModels.ts";
import { parseCount, parseFrames, parseVariations } from "../src/promptPlan.ts";
import { parsePoseMode, type PoseMode } from "../src/poses.ts";
import { parseContentMode, sceneryFormat } from "../src/contentMode.ts";
import { parseResolutionProfile, type ResolutionProfile } from "../src/resolution.ts";
import { resolveImageModels } from "../src/imageModels.ts";
import type { ErrorCode } from "../src/errors.ts";
import { ComparisonError, readComparisons, setComparison } from "./comparisons.ts";
import { tasteRefresh, type TasteRefreshDeps } from "./tasteRefresh.ts";
import { tasteImports } from "./tasteImport.ts";
import { tasteView, updateTaste, type TasteAction } from "./taste.ts";
import { buildPreferenceContext } from "./promptEvolution.ts";
import { listRuns } from "./runs.ts";
import { RunError, type AutopilotRunner } from "./runner.ts";
import { RegenError, frameCountOf, loadSource, parseFrame, parseVariant } from "../src/regenerate.ts";
import { REPAIR_ADAPTER, REPAIR_MODELS, repairEnvironment, repairInfo, repairInstructions } from "../src/repair.ts";

export interface AppDeps {
  runner: AutopilotRunner;
  collectionsDir: string;
  /** output/batches: source of GET /api/runs (default: ../batches next to the collections folder). */
  batchesDir?: string;
  comfyUrl: string;
  port: number;
  webDist?: string;
  publishingDir?: string;
  desktopBridge?: DesktopBridge;
  desktopMain?: (signal:AbortSignal)=>Promise<string>;
  publicationRemote?: import("./releaseRemote.ts").GitHub;
  releaseVision?: import("./releaseVision.ts").Vision;
  /** Thumbnail cache (default: ../thumbs next to the collections folder, inside output/). */
  thumbsDir?: string;
  /** Local Codex model catalog (default: read from the installed Codex CLI). For tests. */
  codexAvailable?: () => Promise<boolean>;
  loadCatalog?: () => Promise<Catalog>;
  /** For tests */
  statusClient?: Pick<ComfyClient, "systemStats" | "queue">;
  tasteAnalysis?: TasteRefreshDeps;
  /** NS-027: Depth library folder (default local/depth) and the client asked for node/adapter presence. For tests. */
  depthDir?: string;
  depthClient?: Partial<Pick<ComfyClient, "objectInfo">>;
  /** NS-031: the client asked whether local repair can run (nodes, mask input, adapter). For tests; default = depthClient. */
  repairClient?: Partial<Pick<ComfyClient, "objectInfo">>;
}

export function buildApp(d: AppDeps) {
  const app = Fastify({ logger: false });
  const thumbsDir = d.thumbsDir ?? join(dirname(resolve(d.collectionsDir)), "thumbs");
  const catalog = d.loadCatalog ?? (() => loadCatalog());
  const batchesDir = d.batchesDir ?? join(dirname(resolve(d.collectionsDir)), "batches");
  const status = d.statusClient ?? new ComfyClient(d.comfyUrl, fetch, 2000);
  const depthClient = d.depthClient ?? new ComfyClient(d.comfyUrl, fetch, 5000);
  const depthDir = d.depthDir ?? DEPTH_DIR;
  const repairClient = d.repairClient ?? depthClient;
  const allowedHosts = new Set([`127.0.0.1:${d.port}`, `localhost:${d.port}`, "127.0.0.1:5173", "localhost:5173"]);

  // Local-only hardening: block DNS rebinding (Host header) and cross-site POSTs (Origin header).
  app.addHook("onRequest", async (req, reply) => {
    if (!allowedHosts.has(String(req.headers.host))) return reply.code(403).send({ error: "forbidden host" });
    const origin = req.headers.origin;
    if (req.method !== "GET" && req.method !== "HEAD" && origin && !allowedHosts.has(origin.replace(/^https?:\/\//, ""))) {
      return reply.code(403).send({ error: "forbidden origin" });
    }
  });

  const bridge=d.desktopBridge ?? new DesktopBridge(new DesktopStore(d.collectionsDir),batchesDir,d.desktopMain);
  const publisher=draftRoutes(app,d.collectionsDir,batchesDir,d.publishingDir,d.releaseVision,undefined,d.publicationRemote,bridge);
  desktopMetadata(app,bridge.store,batchesDir,d.publishingDir,d.releaseVision);
  desktopRoutes(app,bridge.store,()=>d.runner.active,{batches:batchesDir,main:d.desktopMain,bridge,publisher});
  publishing(app, d.publishingDir, undefined, undefined, d.desktopMain);
  app.get<{Params:{id:string}}>("/api/premium/:id",async(req,reply)=>{
    if(!qualityEnabled())return reply.code(404).send();
    const id=req.params.id;
    const c=await readCollection(d.collectionsDir,id);
    if(!c)return reply.code(404).send();
    const choices:Record<string,string>={};
    for(const f of c.frames)if(f.image){
      const choice=await selection(d.collectionsDir,id,f.image).catch(()=>"invalid");
      if(choice)choices[f.image]=choice;
    }
    return reply.header("Cache-Control","no-store").send({...await pending(d.collectionsDir,id),choices});
  });
  app.get<{Params:{id:string,file:string};Querystring:{image?:string;profile?:Profile;thumbnail?:string;sha256?:string}}>("/api/premium/:id/:file",async(req,reply)=>{
    if(!qualityEnabled())return reply.code(404).send();
    try{
      const {id,file}=req.params;
      const {old,output,hasOutput,verifiedOutput,w,h}=await inspect(d.collectionsDir,id,file,req.query.profile);
      reply.header("Cache-Control","no-store");
      if(req.query.image||req.query.thumbnail){
        if(!verifiedOutput)return reply.code(404).send();
        if(req.query.sha256!==undefined&&req.query.sha256!==old?.result)return reply.code(409).send({error:"Версия Premium изменилась."});
        if(req.query.thumbnail)return reply.type("image/webp").send(await sharp(verifiedOutput).resize({width:320}).webp().toBuffer());
        return reply.type("image/png").send(verifiedOutput);
      }
      const check=await readPremium(join(d.collectionsDir,id,"premium-check.json")).then(b=>JSON.parse(b.toString()).rows.find((x:{file:string})=>x.file===file)).catch(()=>undefined);
      const selected=await selection(d.collectionsDir,id,file).catch(()=>"invalid");
      const diagnostic=verifiedOutput&&features().semantic?await readPremium(output+".qc.json","utf8").then(JSON.parse).catch(()=>null):null;
      const finalCheck=diagnostic && old?.result && diagnostic.sha===old.result
        ? {level:diagnostic.level,countChanged:diagnostic.countChanged,faces:diagnostic.after?.faces,flags:diagnostic.after?.flags} : undefined;
      return {selected,check,finalCheck,status:old?.status??"available",w,h,seconds:old?.seconds,operation:old?.operation,
        canRelease:old?.status==="recover"&&!old.result&&!hasOutput,
        preferred:selected===(req.query.profile??"balanced")?"premium":selected==="original"?"original":undefined};
    }catch(e){return reply.code(400).send({error:(e as Error).message});}
  });
  app.post<{Params:{id:string};Body:{file:string;choice:string;profile?:Profile}}>("/api/premium/:id/preference",async(req,reply)=>{
    if(!qualityEnabled())return reply.code(404).send();
    if(d.runner.active)return reply.code(409).send();
    try{await prefer(d.collectionsDir,req.params.id,req.body.file,req.body.choice,req.body.profile);return {done:true};}
    catch(e){return reply.code(409).send({error:(e as Error).message});}
  });
  app.get<{Params:{id:string;file:string};Querystring:{choice?:string}}>("/api/quality/selected/:id/:file",async(req,reply)=>{
    if(!qualityEnabled())return reply.code(404).send();
    const {id,file}=req.params;
    try{
      const choice=await selection(d.collectionsDir,id,file);
      if(req.query.choice!==undefined&&req.query.choice!==choice)
        return reply.code(409).send({error:"Выбранная версия изменилась."});
      if(!choice||!retryChoice(choice))return reply.code(404).send();
      const {bytes}=await verifiedRetryChoice(d.collectionsDir,id,file,choice);
      return reply.header("Cache-Control","no-store").type("image/png").send(bytes);
    }catch(e){return reply.code(409).send({error:(e as Error).message});}
  });
  app.post<{Params:{id:string};Body:{files:string[];release?:string;key?:string;profile?:Profile}}>("/api/premium/:id",async(req,reply)=>{
    if(!qualityEnabled())return reply.code(404).send();
    if(!Array.isArray(req.body?.files))return reply.code(400).send();
    try{await d.runner.premium(req.params.id,req.body.files,req.body.release,req.body.key,req.body.profile);return {done:true};}
    catch(e){return reply.code(409).send({error:(e as Error).message});}
  });
  app.get("/api/quality/stats",async(_,reply)=>{
    if(!features().statistics)return reply.code(404).send();
    return reply.header("Cache-Control","no-store").send(await statistics(d.collectionsDir,batchesDir));
  });
  app.get<{Params:{id:string}}>("/api/quality/check/:id",async(req,reply)=>{
    if(!features().checks||!/^\w[\w.-]*$/.test(req.params.id))return reply.code(404).send();
    const c=await readCollection(d.collectionsDir,req.params.id);
    if(!c)return reply.code(404).send();
    const rows=await reviewCollection(d.collectionsDir,c);
    const result=await Promise.all(rows.map(async row=>{
      const retries=[];
      for(const n of [1,2]){
        try{
          const retry=await retryReview(d.collectionsDir,c.id,row.file,n);
          if(retry){
            const premium:Profile[]=[];
            if(retry.info.level==="Pass" && features().recovery && qualityEnabled()){
              for(const profile of ["gentle","balanced"] as const){
                const result=await inspect(d.collectionsDir,c.id,row.file+".retry-"+n+".png",profile).catch(()=>undefined);
                if(result?.verifiedOutput)premium.push(profile);
              }
            }
            retries.push({...retry.info,premium});
          }
        }catch{retries.push({n,state:"unknown"})}
      }
      return retries.length?{...row,retries}:row;
    }));
    return reply.header("Cache-Control","no-store").send(result);
  });
  app.get<{Params:{id:string;file:string;n:string}}>("/api/quality/retry/:id/:file/:n",async(req,reply)=>{
    if(!features().checks||!/^\w[\w.-]*$/.test(req.params.id))return reply.code(404).send();
    const {id,file,n}=req.params;
    const r=await retryReview(d.collectionsDir,id,file,Number(n),true).catch(()=>undefined);
    if(!r?.bytes)return reply.code(404).send();
    return reply.header("Cache-Control","no-store").type("image/png").send(r.bytes);
  });
  app.get<{Querystring:{pose:string;view:string;revision:string;pack:string}}>("/api/quality/examples",async(req,reply)=>{
    if(!features().reuse||!poseEnabled())return reply.code(404).send();
    const q=req.query;
    const {collections}=await planningHistory(d.collectionsDir,Infinity,batchesDir);
    const rows=[];
    for(const c of collections)for(const f of c.frames){
      const s=f.poseControl,x=s?.scene?.choice;
      if(!s||!x||x.pose!==q.pose||x.pack!==q.pack||x.view!==q.view||String(x.revision)!==q.revision||
        !f.image||f.status!=="done"||c.generation?.customCollection)continue;
      const path=safeImagePath(d.collectionsDir,c.id,f.image);
      if(path && await stat(path).then(v=>v.isFile(),()=>false))
        rows.push({id:c.id,file:f.image,method:s.method,best:c.selections[f.frame]===f.variant});
    }
    return reply.header("Cache-Control","no-store").send(rows.sort((a,b)=>Number(b.best)-Number(a.best)).slice(0,12));
  });
  app.get("/api/poses/history",async (_,reply)=>{
    if (!poseEnabled()) return reply.code(404).send();
    const {collections}=await planningHistory(d.collectionsDir,Infinity,batchesDir);
    return reply.header("Cache-Control","no-store").send(collections.flatMap(c=>c.frames.slice().reverse()
      .filter(f=>f.status==="done" && f.poseControl)
      .map(f=>({pose:f.poseControl!.scene.choice.pose,family:f.poseControl!.family,
        profile:f.poseControl!.profile,series:c.id,position:f.frame,
        rating:c.imageFeedback[f.frame+"-"+f.variant]?.rating ?? c.feedback?.rating ?? undefined}))).slice(0,16));
  });
  app.get("/api/status", async () => {
    let comfy: Record<string, unknown>;
    try {
      const [s, q] = await Promise.all([status.systemStats(), status.queue()]);
      comfy = { ok: true, version: s.system.comfyui_version, queueRunning: q.queue_running.length, queuePending: q.queue_pending.length };
    } catch (e) {
      comfy = { ok: false, error: (e as Error).message };
    }
    return { ...(Object.values(features()).some(Boolean)?{features:features(),quality:true}:{}), ...(poseEnabled()?{poseControl:true}:{}), comfy, run: d.runner.state, director: directorMode() };
  });

  /** Error body: `error` = technical message (unchanged), `code` = stable machine code (src/errors.ts). */
  const fail = (reply: FastifyReply, status: number, code: ErrorCode, error: string) => reply.code(status).send({ error, code });

  app.post("/api/autopilot/cancel", async (req, reply) => {
    const id = (req.body as { runId?: unknown } | null)?.runId;
    if (typeof id !== "string" || !id) return fail(reply, 400, "INVALID_REQUEST", "Expected runId");
    if (!d.runner.cancel(id)) return fail(reply, 409, "INVALID_REQUEST", "Batch is no longer active");
    return reply.code(202).send(d.runner.state);
  });

  const generation = (preview: boolean) => async (req: import("fastify").FastifyRequest, reply: FastifyReply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const custom = body.customCollection === true;
    if (body.contentMode === "scenery" && (custom || body.reference !== undefined))
      return fail(reply,400,"INVALID_GENERATION_SETTINGS","Заказы и референсы доступны для персонажей.");
    const theme = typeof body.theme === "string" ? body.theme.trim() : "";
    let order: { image?: Buffer } | undefined;
    if (custom) {
      if ((!preview && !theme && body.reference === undefined) || (body.theme !== undefined && typeof body.theme !== "string"))
        return fail(reply, 400, "INVALID_REQUEST", "Добавьте описание или референс");
      try {
        order = preview || body.reference === undefined ? {} : { image: await decodeReference(body.reference) };
      } catch {
        return fail(reply, 400, "INVALID_REFERENCE", "Некорректный референс");
      }
    } else if (body.reference !== undefined || (body.customCollection !== undefined && body.customCollection !== false)) {
      return fail(reply, 400, "INVALID_REQUEST", "Референс поддерживается только в Custom Collection");
    }
    let contentMode: ReturnType<typeof parseContentMode>;
    let resolutionProfile: ResolutionProfile;
    let collectionFormat: CollectionFormat;
    let count: number;
    let frames: number;
    let variations: number;
    let images: ReturnType<typeof resolveImageModels>;
    let composition: ReturnType<typeof parseComposition>;
    let codex: ReturnType<typeof resolveSelection>;
    let promptEvolution = false;
    let poseSelection: PoseMode;
    let depth: DepthMode;
    // Everything is validated here, before ComfyUI is contacted and before Codex is started.
    try {
      if (body.planningMode !== undefined && body.planningMode !== "enhanced" && body.planningMode !== "freedom") throw new Error("Invalid planning mode");
      if (body.artDirection !== undefined && !isArtDirection(body.artDirection)) throw new Error("Invalid art direction");
      if (body.referenceLibrary !== undefined && typeof body.referenceLibrary !== "boolean") throw new Error("Invalid reference library");
      if (body.requireReference !== undefined && typeof body.requireReference !== "boolean") throw new Error("Invalid reference switch");
      if (body.creativeMemory !== undefined && typeof body.creativeMemory !== "boolean") throw new Error("Invalid creative memory switch");
      contentMode = parseContentMode(body.contentMode);
      const scenery = contentMode === "scenery";
      collectionFormat = custom ? "same-heroine" : resolveCollectionFormat(body.collectionFormat, scenery ? "freedom" : directorMode());
      if (scenery) {
        sceneryFormat(collectionFormat);
        if (body.artDirection === "character" || body.composition || body.poseSelection === "auto" ||
            body.depthConditioning === "auto" || body.promptEvolution === true)
          throw new Error("Для локаций отключите Character Focus, позы, Depth, настройки персонажа и Prompt Evolution.");
      }
      resolutionProfile = parseResolutionProfile(body.resolutionProfile);
      count = parseCount(body.collections);
      frames = parseFrames(body.frames, custom ? CUSTOM_FRAMES : undefined);
      variations = parseVariations(body.variations);
      if (body.promptEvolution !== undefined && typeof body.promptEvolution !== "boolean") throw new Error("promptEvolution must be a boolean");
      if (custom && (count !== 1 || (body.collectionFormat && body.collectionFormat !== collectionFormat) ||
        body.composition || body.poseSelection === "auto" || body.depthConditioning === "auto"))
        throw new Error("Custom Collection: одна серия со свободными позами");
      promptEvolution = !custom && body.promptEvolution === true;
      poseSelection = parsePoseMode(body.poseSelection); // NS-026: absent = "free", the pre-NS-026 behaviour
      depth = parseDepthMode(body.depthConditioning, poseSelection); // NS-027: absent = "off", the pre-NS-027 behaviour
      images = resolveImageModels(body.imageModels, frames);
      composition = parseComposition(body.composition, frames);
      codex = preview || (body.codexModel == null && body.codexReasoningEffort == null) ? {} : resolveSelection(await catalog(), body.codexModel, body.codexReasoningEffort); // old calls never touch the catalog
    } catch (e) {
      return fail(reply, 400, "INVALID_GENERATION_SETTINGS", (e as Error).message);
    }
    try {
      const args: Parameters<AutopilotRunner["start"]> = [theme || undefined, count, variations, composition, codex, images, promptEvolution, poseSelection, depth, collectionFormat, resolutionProfile,
        body.planningMode === "enhanced" && (contentMode === "scenery" || directorMode() === "freedom"), custom ? body.creativeMemory === true : body.creativeMemory as boolean | undefined, body.requireReference === true, body.artDirection, body.referenceLibrary !== false, order, contentMode];
      if (body.poseControl!==undefined || body.premium===true) args.push(body.poseControl as import("../web/src/poses/control.ts").Control,body.premium===true);
      if(body.premium===true&&body.enhancement)args.push(body.enhancement as {profile:Profile;policy:import("./localQuality.ts").Policy});
      if(body.recovery!==undefined){
        if(!body.poseControl)throw new RunError("INVALID_GENERATION_SETTINGS","Восстановление доступно для постановок",400);
        if(!body.premium||!body.enhancement)args.push(undefined);
        args.push(body.recovery as import("./recovery.ts").Recovery);
      }
      if (preview) return reply.header("Cache-Control","no-store").send(await d.runner.preview(...args));
      return reply.code(202).send(await d.runner.start(...args));
    } catch (e) {
      if (e instanceof RunError) return fail(reply, e.httpStatus, e.code, e.message);
      throw e;
    }
  };
  app.post("/api/autopilot/start", { bodyLimit: 12 * 1024 * 1024 }, generation(false));
  app.post("/api/autopilot/preview", generation(true));

  type TasteQuery = { Querystring: { format?: string } };
  app.get<TasteQuery>("/api/taste", async (req, reply) => {
    try {
      return await tasteView(d.collectionsDir, resolveCollectionFormat(req.query.format, directorMode()), batchesDir);
    } catch (e) {
      return fail(reply, 500, "PREFERENCE_MEMORY_FAILED", (e as Error).message);
    }
  });
  app.post<TasteQuery>("/api/taste", async (req, reply) => {
    try {
      return await updateTaste(d.collectionsDir, req.body as TasteAction, undefined, resolveCollectionFormat(req.query.format, directorMode()), batchesDir);
    } catch (e) {
      return fail(reply, 400, "PREFERENCE_MEMORY_FAILED", (e as Error).message);
    }
  });

  app.get("/api/taste/analysis", async (_req, reply) => {
    try { return await tasteRefresh(d.collectionsDir, undefined, { ...d.tasteAnalysis, batchesDir }); }
    catch (e) { return fail(reply, 500, "PREFERENCE_MEMORY_FAILED", (e as Error).message); }
  });
  app.post("/api/taste/analysis", async (req, reply) => {
    try { return await tasteRefresh(d.collectionsDir, req.body ?? null, { ...d.tasteAnalysis, batchesDir }); }
    catch (e) { return fail(reply, 400, "PREFERENCE_MEMORY_FAILED", (e as Error).message); }
  });
  app.get("/api/taste/experiments", async (_req, reply) => {
    try { return await tasteImports(d.collectionsDir); }
    catch (e) { return fail(reply, 500, "PREFERENCE_MEMORY_FAILED", (e as Error).message); }
  });
  app.post("/api/taste/experiments", { bodyLimit: 512 * 1024 }, async (req, reply) => {
    try { return await tasteImports(d.collectionsDir, req.body ?? null); }
    catch (e) { return fail(reply, 400, "PREFERENCE_MEMORY_FAILED", (e as Error).message); }
  });

  /** NS-020: what Prompt Evolution would send to Codex right now. Read-only, local analysis; Codex is never called. Same algorithm as a run. */
  app.get<{ Querystring: { planningMode?: string } }>("/api/prompt-evolution/preview", async (req, reply) => {
    try {
      const { memory, text } = await buildPreferenceContext(d.collectionsDir, undefined, req.query.planningMode === "enhanced" && directorMode() === "freedom", batchesDir);
      return { memory, text, chars: text.length, applied: text.length > 0 };
    } catch (e) {
      return fail(reply, 500, "PREFERENCE_MEMORY_FAILED", (e as Error).message);
    }
  });

  /** NS-027: is Depth usable right now? Reads the local library and asks ComfyUI which nodes/adapter it lists (presence only, never the hash). */
  app.get("/api/depth/status", async () => {
    let lib;
    try {
      lib = loadDepthLibrary(depthDir, loadPoseCatalog());
    } catch (e) {
      lib = { ok: false as const, error: (e as Error).message };
    }
    const library = lib.ok
      ? {
          available: true,
          version: lib.library.version,
          adapter: lib.library.adapter.file,
          maps: lib.library.maps.map((m) => ({ id: m.id, poseId: m.poseId, status: m.status, views: m.views, crops: m.crops, viewpoints: m.viewpoints, models: m.models, size: m.size })),
          excluded: lib.library.excluded,
        }
      : { available: false, error: lib.error };
    const comfy = lib.ok ? { ...(await depthEnvironment(depthClient, lib.library.adapter.file)), check: "listed-by-comfyui" as const } : null;
    const instructions = lib.ok && comfy?.nodes && !comfy.adapter ? adapterInstructions(lib.library) : undefined;
    return { library, comfy, ...(instructions ? { instructions } : {}) };
  });

  app.get("/api/codex/models", async () => {
    const [c, available] = await Promise.all([catalog(), d.codexAvailable?.()]);
    return { available, source: c.source, error: c.error, models: c.models.map((m) => ({ ...m, efforts: m.efforts.map((id) => ({ id, label: effortLabel(id) })) })) };
  });

  app.get("/api/runs", async (req) => {
    const limit = Math.min(Number((req.query as { limit?: string }).limit) || 20, 50);
    return listRuns(batchesDir, limit, d.runner.active ? d.runner.state.runId : undefined,
      (req.query as { summary?: string }).summary === "1" ? d.collectionsDir : undefined);
  });

  const activeId = () => (d.runner.active ? d.runner.state.collectionId : undefined);

  // Keep the original customer brief in storage. The Library needs only
  // generation metadata, even on the pre-existing list and detail routes.
  function libraryView(c: CollectionView) {
    if (!c.privateSource || !c.generation) return c;
    const { imageModels, composition, resolutionProfile, width, height, pose, depth } = c.generation;
    return { ...c, generation: { customCollection:c.generation.customCollection, theme:null, imageModels, composition, resolutionProfile, width, height, pose, depth } };
  }

  app.get("/api/collections", async (req) => {
    const { limit: requested } = req.query as { limit?: string };
    const limit = requested === "all" ? Infinity : Math.min(Number(requested) || 20, 50);
    return (await listCollections(d.collectionsDir, limit, activeId())).map(libraryView);
  });

  app.get("/api/collections/:id", async (req, reply) => {
    const c = await readCollection(d.collectionsDir, (req.params as { id: string }).id, activeId());
    return c ? libraryView(c) : fail(reply, 404, "COLLECTION_NOT_FOUND", "collection not found");
  });

  app.get("/api/collections/:id/export", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const c = await readCollection(d.collectionsDir, id, activeId());
    if (!c) return fail(reply, 404, "COLLECTION_NOT_FOUND", "collection not found");
    try {
      const files = await planExport(d.collectionsDir, c);
      reply.type("application/zip").header("content-disposition", `attachment; filename="${basename(id)}-selected.zip"`);
      return reply.send(zipStream(files));
    } catch (e) {
      if (e instanceof ExportError) return fail(reply, e.httpStatus, e.code, e.message);
      throw e;
    }
  });

  app.get<{ Params: { id: string; frame: string; variant: string } }>(
    "/api/collections/:id/frames/:frame/variants/:variant/details", async (req,reply) => {
      reply.header("Cache-Control","no-store");
      const {id,frame,variant} = req.params;
      try {
        return await variantDetails(d.collectionsDir,batchesDir,id,frame,variant);
      } catch (e) {
        if (e instanceof RegenError) return fail(reply,e.httpStatus,e.code,e.message);
        return fail(reply,500,"SOURCE_UNAVAILABLE","Не удалось прочитать данные варианта");
      }
    });

  /** The positive prompt a variant was actually generated with, and whether it can be regenerated. Reads only saved files of that collection. */
  app.get("/api/collections/:id/frames/:frame/variants/:variant/prompt", async (req, reply) => {
    reply.header("Cache-Control","no-store");
    const p = req.params as { id: string; frame: string; variant: string };
    try {
      const frame = parseFrame(p.frame, await frameCountOf(d.collectionsDir, p.id));
      const variant = parseVariant(p.variant);
      try {
        const s = await loadSource(d.collectionsDir, p.id, frame, variant);
        // NS-027: when the saved graph has a depth map, the UI gets what the map supports to pre-check an edited prompt.
        const dn = depthOf(s.graph);
        const cond = s.conditioning?.mode === "depth" ? s.conditioning : undefined;
        const depth = dn ? { applied: true, ...(cond ? { mapId: cond.mapId, spec: cond.spec } : {}), requirements: s.requirements } : undefined;
        return { frame, variant, model: s.model, positive: s.positive, negativeSource: s.negative.source,
          negativeText: s.negative.text, historicalNegative: negativeHistory(s.graph, s.negative), promptEdited: s.promptEdited, available: true, ...(depth ? { depth } : {}) };
      } catch (e) {
        if (e instanceof RegenError && (e.code === "SOURCE_UNAVAILABLE" || e.code === "REPAIR_NOT_REGENERABLE")) return { frame, variant, available: false, code: e.code, reason: e.message };
        throw e;
      }
    } catch (e) {
      if (e instanceof RegenError) return fail(reply, e.httpStatus, e.code, e.message);
      throw e;
    }
  });

  /** Creates ONE new variant of one frame (no Codex). 202 = accepted and running in the background; 409 ALREADY_RUNNING while anything else runs. */
  app.post("/api/collections/:id/frames/:frame/regenerate", async (req, reply) => {
    const p = req.params as { id: string; frame: string };
    const body = (req.body ?? {}) as Record<string, unknown>;
    try {
      const state = await d.runner.startRegeneration({ collectionId: p.id, frame: p.frame, sourceVariant: body.sourceVariant, positive: body.positive, depth: body.depth });
      return reply.code(202).send(state);
    } catch (e) {
      if (e instanceof RunError || e instanceof RegenError) return fail(reply, e.httpStatus, e.code, e.message);
      throw e;
    }
  });

  /** NS-031: can local repair run right now? Nodes, the mask input of AnimaLLLiteApply and the adapter (presence only, never the hash). */
  app.get("/api/repair/status", async () => {
    const env = await repairEnvironment(repairClient);
    const instructions = env.nodes && env.maskInput && !env.adapter ? repairInstructions() : undefined;
    return { ready: !env.problems.length, ...env, adapterFile: REPAIR_ADAPTER.file, adapterSha256: REPAIR_ADAPTER.sha256, models: REPAIR_MODELS, check: "listed-by-comfyui" as const, ...(instructions ? { instructions } : {}) };
  });

  /** NS-031: is this variant repairable (model verified, graph readable), its size and the processing areas that fit. Reads only saved files. */
  app.get("/api/collections/:id/frames/:frame/variants/:variant/repair", async (req, reply) => {
    const p = req.params as { id: string; frame: string; variant: string };
    try {
      const frame = parseFrame(p.frame, await frameCountOf(d.collectionsDir, p.id));
      return await repairInfo(d.collectionsDir, p.id, frame, parseVariant(p.variant));
    } catch (e) {
      if (e instanceof RegenError) return fail(reply, e.httpStatus, e.code, e.message);
      throw e;
    }
  });

  /** NS-031: repairs a painted area as ONE new variant (Inpainting v2, no Codex). 202 = accepted; 409 ALREADY_RUNNING while anything else runs. */
  app.post("/api/collections/:id/frames/:frame/repair", { bodyLimit: 12 * 1024 * 1024 }, async (req, reply) => {
    const p = req.params as { id: string; frame: string };
    try {
      return reply.code(202).send(await d.runner.startRepair({ collectionId: p.id, frame: p.frame, body: req.body }));
    } catch (e) {
      if (e instanceof RunError || e instanceof RegenError) return fail(reply, e.httpStatus, e.code, e.message);
      throw e;
    }
  });

  app.put("/api/collections/:id/selection", async (req, reply) => {
    const { frame, variant } = (req.body ?? {}) as { frame?: unknown; variant?: unknown };
    try {
      const id = (req.params as { id: string }).id;
      const selections = await setSelection(d.collectionsDir, id, frame, variant);
      return { selections, export: (await readCollection(d.collectionsDir, id, activeId()))?.export };
    } catch (e) {
      if (e instanceof SelectionError) return e.message === "collection not found" ? fail(reply, 404, "COLLECTION_NOT_FOUND", e.message) : fail(reply, 400, "INVALID_REQUEST", e.message);
      throw e;
    }
  });

  /** NS-018: quality verdict + reasons for one image. { verdict: "like"|"dislike"|null, tags?: string[] }; null removes it. */
  app.put("/api/collections/:id/frames/:frame/variants/:variant/feedback", async (req, reply) => {
    const p = req.params as { id: string; frame: string; variant: string };
    const num = (s: string) => (/^\d{1,3}$/.test(s) ? Number(s) : NaN);
    try {
      return { frame: num(p.frame), variant: num(p.variant), feedback: await setImageFeedback(d.collectionsDir, p.id, num(p.frame), num(p.variant), req.body ?? {}) };
    } catch (e) {
      if (e instanceof ImageFeedbackFileError) return fail(reply, 409, "FEEDBACK_FILE_UNREADABLE", e.message);
      if (e instanceof ImageFeedbackError) return e.message === "collection not found" ? fail(reply, 404, "COLLECTION_NOT_FOUND", e.message) : fail(reply, 400, "INVALID_REQUEST", e.message);
      throw e;
    }
  });

  app.get("/api/collections/:id/image-feedback", async (req, reply) => {
    const c = await readCollection(d.collectionsDir, (req.params as { id: string }).id, activeId());
    return c ? { images: c.imageFeedback } : fail(reply, 404, "COLLECTION_NOT_FOUND", "collection not found");
  });

  /** NS-019 Image Arena: pairwise verdicts between variants of one frame. */
  app.get("/api/collections/:id/comparisons", async (req, reply) => {
    try {
      return { comparisons: await readComparisons(d.collectionsDir, (req.params as { id: string }).id) };
    } catch (e) {
      if (e instanceof ComparisonError) return fail(reply, e.httpStatus, e.code, e.message);
      throw e;
    }
  });

  app.put("/api/collections/:id/frames/:frame/comparisons", async (req, reply) => {
    const p = req.params as { id: string; frame: string };
    try {
      return { comparison: await setComparison(d.collectionsDir, p.id, /^\d{1,3}$/.test(p.frame) ? Number(p.frame) : NaN, req.body ?? {}) };
    } catch (e) {
      if (e instanceof ComparisonError) return fail(reply, e.httpStatus, e.code, e.message);
      throw e;
    }
  });

  app.put("/api/collections/:id/feedback", async (req, reply) => {
    try {
      return { feedback: await setFeedback(d.collectionsDir, (req.params as { id: string }).id, req.body ?? {}) };
    } catch (e) {
      if (e instanceof FeedbackError) return e.message === "collection not found" ? fail(reply, 404, "COLLECTION_NOT_FOUND", e.message) : fail(reply, 400, "INVALID_REQUEST", e.message);
      throw e;
    }
  });

  app.get("/api/collections/:id/images/:file", async (req, reply) => {
    const { id, file } = req.params as { id: string; file: string };
    const p = safeImagePath(d.collectionsDir, id, file);
    if (!p) return reply.code(404).send({ error: "not found" });
    try {
      await stat(p);
    } catch {
      return reply.code(404).send({ error: "not found" });
    }
    reply.type("image/png").header("cache-control", "private, max-age=3600");
    if ((req.query as { download?: string }).download) {
      reply.header("content-disposition", `attachment; filename="${basename(id)}-${file}"`);
    }
    return reply.send(createReadStream(p));
  });

  app.get("/api/collections/:id/thumbs/:file", async (req, reply) => {
    const { id, file } = req.params as { id: string; file: string };
    const p = safeImagePath(d.collectionsDir, id, file);
    if (!p) return reply.code(404).send({ error: "not found" });
    try {
      await stat(p);
    } catch {
      return reply.code(404).send({ error: "not found" });
    }
    try {
      reply.type("image/webp").header("cache-control", "private, max-age=3600");
      return reply.send(createReadStream(await getThumbnail(thumbsDir, id, p)));
    } catch {
      // Live slots only accept decoded previews, never a possibly damaged PNG.
      if ((req.query as { preview?: string }).preview === "1") {
        return reply.code(422).header("cache-control", "no-store").type("text/plain").send("Preview unavailable");
      }
      // Thumbnail failed: serve the untouched original instead.
      reply.type("image/png").header("x-thumbnail", "fallback");
      return reply.send(createReadStream(p));
    }
  });

  if (d.webDist) {
    void app.register(fastifyStatic, { root: resolve(d.webDist) });
    app.get("/favicon.ico", (_, reply) => reply.redirect("/favicon.svg"));
  }
  return app;
}
