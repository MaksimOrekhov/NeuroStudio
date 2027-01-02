import {differences} from "./publicationReview.ts"
import {Queue,initQueue,enqueue,lockedDrafts,jobs} from "./publication.ts"
import type {GitHub} from "./releaseRemote.ts"
import {existsSync} from "node:fs"
import { randomUUID, createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { FastifyInstance } from "fastify";
import type { ReleaseDraft, DraftSummary } from "../src/releaseDraft.ts";
import { DraftError, draftSources, positive, validId } from "./draftSources.ts";
import { acceptSuggestions, analyzeVision, editMetadata, invalidate, localAnalysis, verifyContract, type AnalysisCommand } from "./releaseAnalysis.ts";
import { codexVision, type Vision } from "./releaseVision.ts";
import {Reviews,fingerprint} from "./releaseReview.ts";
import {validDate} from "../src/releaseReview.ts";

const digest = (body: string) => createHash("sha256").update(body).digest("hex");
const conflict = () => new DraftError("Черновик изменён в другом окне. Откройте актуальную версию.",409);
const invalid = () => new DraftError("Некорректное действие с черновиком.");
type Row = { id:string; revision:number; body:string; checksum:string };

function decode(row: Row): ReleaseDraft {
  try {
    if (digest(row.body) !== row.checksum) throw invalid();
    const d: ReleaseDraft = JSON.parse(row.body);
    // Schema 1 before provenance tracking: keep the exact saved selection.
    if (d.privacy === undefined && d.pendingBest === undefined) {
      d.privacy = d.manual ? "private" : "unknown";
      d.pendingBest = [];
    }
    if (d.schema !== 1 || d.draftId !== row.id || d.revision !== row.revision || !positive(d.revision) ||
        !validId(d.collectionId) || !Array.isArray(d.picks) || new Set(d.picks.map(p => p.frame)).size !== d.picks.length ||
        !d.picks.every(p => positive(p.frame) && positive(p.variant) && /^[a-f0-9]{64}$/.test(p.sha256)) ||
        !["private","public","unknown"].includes(d.privacy) || !Array.isArray(d.pendingBest) ||
        !d.pendingBest.every(p => positive(p.frame) && positive(p.variant) &&
          ["missing","damaged","unavailable"].includes(p.reason) && !d.picks.some(item => item.frame === p.frame)) ||
        new Set(d.pendingBest.map(p => p.frame)).size !== d.pendingBest.length ||
        (d.picks.length ? !d.picks.some(p => p.frame === d.cover) : d.cover !== null) ||
        !["draft","empty","blocked"].includes(d.status) || typeof d.manual !== "boolean" ||
        !Number.isFinite(Date.parse(d.createdAt)) || !Number.isFinite(Date.parse(d.updatedAt))) throw invalid();
    return d;
  } catch {
    throw new DraftError("Данные черновика повреждены. Восстановите резервную копию или создайте новый выпуск.",422);
  }
}

const actions = {
  resume:["draftId","revision","reviewId"],
  review:["draftId","revision"], dismiss:["draftId","revision"],
  publish:["draftId","revision","reviewId","rights","publicOnly","mode"],
  approve:["draftId","revision","reviewId","rights","publicOnly"],
  date:["draftId","revision","publishedAt"], accept:["draftId","revision","target"],
  unlock:["draftId","revision","target"],
  unlockCover:["draftId","revision"],
  pinCover:["draftId","revision"],
  suggestCover:["draftId","revision","frame"],
  reorder:["draftId","revision","frame","index"],
  local:["draftId","revision"],
  fill:["draftId","revision","target","field","consent","refresh"],
  vision:["draftId","revision","target","field","consent","refresh"],
  metadata:["draftId","revision","target","field","operation","value"],
  list: [], create:["collectionId"], open:["draftId"],
  duplicate:["draftId","revision"], delete:["draftId","revision"],
  select:["draftId","revision","frame","variant"], remove:["draftId","revision","frame"],
  cover:["draftId","revision","frame"], move:["draftId","revision","frame","direction"],
};
type Command = AnalysisCommand & { action:keyof typeof actions; collectionId:string; draftId:string; revision:number;
  frame:number; variant:number; direction:number; index:number; publishedAt:string;
  mode:'manual'|'auto'; reviewId:string; rights:boolean; publicOnly:boolean };

function command(input: unknown): Command {
  const cmd = input as Command;
  if (!cmd || typeof cmd.action !== "string" || !Object.hasOwn(actions,cmd.action)) throw invalid();
  const keys: string[] = actions[cmd.action];
  if(cmd.action==="fill" && (cmd.field!=="" || cmd.target!==0 || cmd.refresh!==false)) throw invalid();
  if (Object.keys(cmd).length !== keys.length + 1 || !keys.every(key => Object.hasOwn(cmd,key)) ||
      (keys.includes("draftId") && (typeof cmd.draftId !== "string" || !/^[a-f0-9-]{36}$/.test(cmd.draftId))) ||
      (keys.includes("collectionId") && !validId(cmd.collectionId)) ||
      (keys.includes("revision") && !positive(cmd.revision)) ||
      (keys.includes("frame") && !positive(cmd.frame)) || (keys.includes("variant") && !positive(cmd.variant)) ||
      (keys.includes("direction") && ![1,-1].includes(cmd.direction))) throw invalid();
  return cmd;
}

function summaries(db: DatabaseSync): DraftSummary[] {
  const blocked=lockedDrafts(db)
  return (db.prepare("SELECT * FROM drafts ORDER BY rowid DESC").all() as Row[]).map(row => {
    try {
      const { draftId,collectionId,updatedAt,status,picks,revision } = decode(row);
      return { draftId,collectionId,updatedAt,status,count:picks.length,revision,locked:blocked.has(draftId) };
    } catch {
      return { draftId:row.id,collectionId:"",updatedAt:"",count:0,revision:row.revision,status:"blocked" as const,broken:true };
    }
  }).sort((a,b) => b.updatedAt.localeCompare(a.updatedAt));
}

async function execute(db: DatabaseSync, dir: string, batches: string, cmd: Command,
  signal:AbortSignal, vision:Vision, reviews:Reviews, publishingDir?:string) {
  const {draftId,revision,frame}=cmd
 const sending=cmd.action==="publish"
 const action=sending?"approve":cmd.action==="fill"?"vision":cmd.action
 if(sending&&(cmd.mode!=="manual"&&cmd.mode!=="auto"||cmd.rights!==true||cmd.publicOnly!==true))throw invalid()
  if (action === "list") return summaries(db);
  if (action === "delete") {
    if (!db.prepare("DELETE FROM drafts WHERE id=? AND revision=?").run(draftId,revision).changes) throw conflict();
    reviews.stop(draftId);
    db.prepare("DELETE FROM identities WHERE id=?").run(draftId);
    return { deleted:true };
  }
  let draft: ReleaseDraft;
  let publicationId: string | undefined;
  const now = new Date().toISOString();
  if (action === "create") {
    draft = { schema:1, draftId:randomUUID(), revision:1, collectionId:cmd.collectionId, createdAt:now,
      updatedAt:now, manual:true, privacy:"unknown", pendingBest:[], status:"empty", approval:null, picks:[], cover:null };
  } else {
    const row = db.prepare("SELECT * FROM drafts WHERE id=?").get(draftId) as Row | undefined;
    if (!row) throw new DraftError("Черновик удалён. Вернитесь к списку.",404);
    draft = decode(row);
    if(sending && draft.approval?.mode===cmd.mode && draft.approval?.revision===revision && draft.approval.reviewId===cmd.reviewId)
    {
      const job = db.prepare("SELECT id FROM publications WHERE draft=? AND revision=?").get(draftId, revision);
      const { options } = await draftSources(dir,batches,draft.collectionId);
      return { publicationId: job?.id as string | undefined, draft, options, problems: {} };
    }
    if (action !== "open" && revision !== draft.revision) throw conflict();
  }

  const source = await draftSources(dir,batches,draft.collectionId);
  const previous = JSON.stringify(draft.picks);
  const priorLocal = action==="local" ? JSON.stringify(draft) : undefined;
  if(draftId&&lockedDrafts(db).has(draftId)){
   if(action==="open")return {draft,options:source.options,problems:await source.verify(draft.picks)}
   throw new DraftError("Выпуск в очереди. Сначала остановите отправку.",409)
  }
  if(action==="dismiss"){
    reviews.stop(draftId);
    return {ok:true};
  }
  const last = action==="review" || action==="resume" ?
    jobs(db).reverse().find(j=>j.draftId===draftId && !j.replaced) : undefined;
  if(action==="resume"){
    if(!draft.metadata || draft.status!=="draft" || draft.approval) throw conflict();
    await verifyContract(draft.metadata,publishingDir);
    const review=await reviews.recheck(draft,cmd.reviewId,signal);
    const problems=await source.verify(draft.picks);
    if(Object.keys(problems).length) throw new DraftError("Исходники изменены или недоступны. Обновите черновик.",409);
    await verifyContract(draft.metadata,publishingDir);
    signal.throwIfAborted();
    if(!db.prepare("SELECT id FROM drafts WHERE id=? AND revision=?").get(draftId,revision)) throw conflict();
    reviews.assertLive(draft,review);
    return {draft,options:source.options,problems,review, changes:last && differences(last,review)};
  }
  if(action!=="open" && action!=="approve" && action!=="duplicate") reviews.stop(draftId);
  let assignment="",title=""
  let confirmed: import("../src/releaseReview.ts").Review | undefined
  let approved:ReleaseDraft["approval"]=null;
  let stale=false;
  if(action==="open" && draft.approval){
    const a=draft.approval;
    stale=a.content!==fingerprint(draft) || a.revision+1!==draft.revision ||
      !await reviews.current(draft,a.base,signal).catch(()=>false);
    if(!stale) try {await verifyContract(draft.metadata!,publishingDir);} catch {stale=true;}
  }
  if (action === "create") {
    Object.assign(draft,await source.initial());
    draft.cover = draft.picks[0]?.frame ?? null;
    draft.coverSource = "local";
  } else if(action==="date"){
    if(!validDate(cmd.publishedAt)) throw invalid();
    draft.publishedAt=cmd.publishedAt;
  } else if(action==="suggestCover"){
    if(!draft.picks.some(p=>p.frame===frame)) throw invalid();
    if(draft.metadata?.recommended===frame) draft.coverSource="vision";
    else if(draft.metadata?.localCover?.frame===frame) draft.coverSource="local";
    else throw invalid();
    draft.cover=frame;
    draft.coverPinned=true;
  } else if(action==="pinCover" || action==="unlockCover"){
    if(!draft.cover || !draft.metadata) throw invalid();
    draft.coverPinned=action==="pinCover";
  } else if(action==="review" || action==="approve" || action==="accept" || action==="unlock"){
    if(!draft.metadata || draft.status!=="draft" || Object.keys(await source.verify(draft.picks)).length)
      throw new DraftError("Проверьте исходники.",409);
    await verifyContract(draft.metadata,publishingDir);
    if(action==="accept" || action==="unlock") acceptSuggestions(draft,cmd.target,action==="unlock");
    else if(action==="approve"){
      if(cmd.rights!==true || cmd.publicOnly!==true || draft.approval) throw invalid();
      approved=await reviews.confirm(draft,cmd.reviewId,signal);
      if(sending){
        assignment=String(db.prepare("SELECT body FROM identities WHERE id=?").get(draftId)?.body??"")
        if(!assignment||assignment!==reviews.assigned(draftId))throw conflict()
        confirmed=reviews.assertPending(draft,cmd.reviewId)
        title=confirmed.entry.release.title
        approved={...approved,mode:cmd.mode,assignmentHash:digest(assignment)}
      }
    } else {
      // Editable drafts have no public identity. Let the site allocate against
      // current entries and full history; only execution pins assignment.json.
      const result=await reviews.prepare(draft,source.selectedBytes,undefined,signal);
      try{
        await verifyContract(draft.metadata,publishingDir);
        if(Object.keys(await source.verify(draft.picks)).length ||
           !db.prepare("SELECT id FROM drafts WHERE id=? AND revision=?").get(draftId,revision)) throw conflict();
        signal.throwIfAborted();
        reviews.assertLive(draft,result.review);
        db.prepare("INSERT OR REPLACE INTO identities VALUES(?,?)").run(draftId,result.identity);
        return {draft,options:source.options,problems:{},review:result.review,changes:last && differences(last,result.review)};
      }catch(e){reviews.stop(draftId);throw e;}
    }
  } else if (action === "metadata" || action === "local" || action === "vision") {
    if (draft.status !== "draft" || Object.keys(await source.verify(draft.picks)).length)
      throw new DraftError("Проверьте выбранные исходники и обновите черновик.",409);
    const ctx = { db,signal,vision,publishingDir,read:source.selectedBytes,
      current:()=>!!db.prepare("SELECT id FROM drafts WHERE id=? AND revision=?").get(draftId,revision) };
    if (action === "local") {
      draft.publishedAt??=now.slice(0,10);
      await localAnalysis(draft,ctx);
    }
    else if (action === "metadata") editMetadata(draft,cmd);
    else {
      const currentPrivacy=await source.currentPrivacy();
      if(currentPrivacy!==draft.privacy) throw new DraftError("Доступ к коллекции изменился. Создайте новый черновик.",403);
      await analyzeVision(draft,{...cmd,onlyEmpty:cmd.action==="fill"},ctx);
    }
  } else if (action === "duplicate") {
    draft = { ...draft, draftId:randomUUID(), revision:1, createdAt:now, updatedAt:now };
  } else if (action !== "open") {
    const picks = draft.picks;
    const i = picks.findIndex(p => p.frame === frame);
    if (action === "select") {
      const pick = await source.pick(frame,cmd.variant);
      picks[i < 0 ? picks.length : i] = pick;
      draft.cover ??= frame;
    } else if (action === "remove") {
      if (i >= 0) {
        picks.splice(i,1);
        if (draft.cover === frame) {
          draft.cover = picks[0]?.frame ?? null;
          draft.coverSource = "local";
          delete draft.coverPinned;
        }
      } else if (!draft.pendingBest.some(p => p.frame === frame)) throw invalid();
    } else {
      if (i < 0) throw invalid();
      if (action === "cover") { draft.cover = frame; draft.coverSource = "manual"; draft.coverPinned=true; }
      else if(action==="reorder"){
        if(!Number.isInteger(cmd.index) || !picks[cmd.index]) throw invalid();
        picks.splice(cmd.index,0,...picks.splice(i,1));
      }
      else {
        const j = i + cmd.direction;
        if (!picks[j]) throw invalid();
        [picks[i],picks[j]] = [picks[j],picks[i]];
      }
    }
    if (action === "select" || action === "remove")
      draft.pendingBest = draft.pendingBest.filter(p => p.frame !== frame);
  }

  if (previous !== JSON.stringify(draft.picks)) invalidate(draft,JSON.parse(previous));
  const problems = await source.verify(draft.picks);
  if ((action === "vision" || approved) && Object.keys(problems).length)
    throw new DraftError("Исходники изменились во время анализа. Обновите черновик.",409);
  if (draft.metadata && (action==="suggestCover" || action==="vision" || action==="local" || approved || action==="accept" ||
      (action==="metadata" && cmd.operation==="accept") ||
      (action==="cover" && frame===draft.metadata.recommended)))
    await verifyContract(draft.metadata,publishingDir);
  // The preview probe and source verification can outlive the reviewed SHA.
  // Recheck before the synchronous compare-and-swap, outside the transaction.
  if(approved && !await reviews.current(draft,approved.base,signal))
    throw new DraftError("Основная ветка сайта изменилась. Подготовьте новый просмотр.",409);
  signal.throwIfAborted();
  if(approved) reviews.assertPending(draft,approved.reviewId);
  const status = draft.pendingBest.length || Object.keys(problems).length ? "blocked" : draft.picks.length ? "draft" : "empty";
  if(priorLocal && !draft.approval && draft.status===status && priorLocal===JSON.stringify(draft)) {
    if(!db.prepare("SELECT id FROM drafts WHERE id=? AND revision=?").get(draftId,revision)) throw conflict();
    return {draft,options:source.options,problems};
  }
  if (action !== "open" || stale || draft.status !== status || (status !== "draft" && draft.approval !== null)) {
    draft.status = status;
    draft.approval = approved;
    draft.updatedAt = now;
    const insert = action === "create" || action === "duplicate";
    if (!insert) draft.revision++;
    const body = JSON.stringify(draft);
    // Single-statement compare-and-swap after file I/O. Never hold a SQLite lock while decoding PNGs.
    const hash = digest(body);
    if(sending)db.exec("BEGIN IMMEDIATE")
    try{
    if (action === "duplicate") {
      if (!db.prepare("INSERT INTO drafts(id,revision,body,checksum) SELECT ?,?,?,? FROM drafts WHERE id=? AND revision=?")
        .run(draft.draftId,1,body,hash,draftId,revision).changes) throw conflict();
    } else if (action === "create") {
      db.prepare("INSERT INTO drafts(id,revision,body,checksum) VALUES(?,?,?,?)").run(draft.draftId,1,body,hash);
    } else if (!db.prepare("UPDATE drafts SET revision=?,body=?,checksum=? WHERE id=? AND revision=?")
      .run(draft.revision,body,hash,draftId,draft.revision-1).changes) throw conflict();
    if(sending){publicationId=enqueue(db,draft,assignment,title,confirmed);db.exec("COMMIT")}
    }catch(e){if(sending)db.exec("ROLLBACK");throw e}
  }
  if(approved || stale || status!=="draft") reviews.stop(draftId);
  return { draft,options:source.options,problems,publicationId };
}

export function draftRoutes(app: FastifyInstance, dir: string, batches: string, publishingDir?:string, vision:Vision=codexVision, reviews=new Reviews(publishingDir),remote?:GitHub, desktop?:import("./desktopBridge.ts").DesktopBridge) {
  let db: DatabaseSync | undefined;
  const analyzing=new Set<string>();
  const checking=new Set<string>();
  let queue:Queue|undefined
  function initialize(Database:typeof DatabaseSync){
    if(db&&queue)return db
    const folder=dirname(resolve(dir))
    mkdirSync(folder,{recursive:true})
    const conn=new Database(join(folder,"release-drafts.sqlite"))
    conn.exec("PRAGMA busy_timeout=2000; CREATE TABLE IF NOT EXISTS drafts(id TEXT PRIMARY KEY, revision INTEGER NOT NULL, body TEXT NOT NULL, checksum TEXT NOT NULL)")
    initQueue(conn)
    db=conn
    queue=new Queue(conn,id=>decode(conn.prepare("SELECT * FROM drafts WHERE id=?").get(id) as Row),dir,batches,publishingDir,remote,desktop)
    queue.start()
    return conn
  }
  const exists=()=>existsSync(join(dirname(resolve(dir)),"release-drafts.sqlite"))
  app.addHook("onReady",async()=>{if(exists())initialize((await import("node:sqlite")).DatabaseSync)})
  app.post("/api/publications",async(req,reply)=>{
   if(req.headers.origin!=="http://"+req.headers.host)return reply.code(403).send()
   try{
    const {action,id,token}=req.body as {action:string;id:string;token?:string}
    if(!exists()&&!queue&&action==="list")return []
    initialize((await import("node:sqlite")).DatabaseSync)
    if(["preview","apply","archive"].includes(action)){
      try{return await queue!.auditPublication(id,action,token)}
      catch(e){
        const {Changed}=await import("./publicationGuard.ts");
        return reply.code(409).send({message:e instanceof Changed || e instanceof DraftError ? e.message :
          "Не удалось подтвердить публикацию. Проверьте GitHub и Pages, затем повторите сверку."})
      }
    }
    if(action!=="list"){await queue!.command(id,action);queue!.start()}
    return queue!.list()
   }catch(e){return reply.code(409).send({message:e instanceof DraftError?e.message:"Не удалось прочитать очередь."})}
  })
  app.addHook("onClose",async () => { await queue?.close();db?.close(); await reviews.close(); });
  app.post("/api/drafts",async (req,reply) => {
    if (req.headers.origin !== "http://" + req.headers.host) return reply.code(403).send();
    try {
      const cmd = command(req.body);
      const { DatabaseSync } = await import("node:sqlite");
      const conn=initialize(DatabaseSync)
      if(cmd.action==="delete" && (lockedDrafts(conn).has(cmd.draftId) ||
        jobs(conn).some(j=>j.draftId===cmd.draftId && j.needsConsent && !j.replaced)))
        throw new DraftError("Сначала отмените выпуск в очереди.",409)
      const controller=new AbortController();
      reply.raw.once("close",()=>controller.abort());
      if(cmd.action==="vision" || cmd.action==="fill") {
        if(analyzing.has(cmd.draftId)) throw new DraftError("Vision уже анализирует этот выпуск. Дождитесь окончания.",409);
        analyzing.add(cmd.draftId);
      }
      const exclusive=["review","resume","approve","publish"].includes(cmd.action);
      if(exclusive){
        if(checking.has(cmd.draftId))throw new DraftError("Проверка уже выполняется. Дождитесь окончания.",409);
        checking.add(cmd.draftId);
      }
      const cleanup=cmd.action==="resume" || cmd.action==="approve" || cmd.action==="publish"
        ? reviews.cleanup(cmd.draftId,cmd.revision,cmd.reviewId) : undefined;
      try {
        const response=await execute(conn,dir,batches,cmd,controller.signal,vision,reviews,publishingDir);
        if(cmd.action==="publish")queue!.start()
        return response
      }
      catch(e){
        if(cmd.action==="resume" || (cmd.rights===true && cmd.publicOnly===true)) cleanup?.();
        throw e;
      }
      finally {
        if(cmd.action==="vision" || cmd.action==="fill") analyzing.delete(cmd.draftId);
        if(exclusive) checking.delete(cmd.draftId);
      }
    } catch (e) {
      if (e instanceof DraftError) return reply.code(e.status).send({ message:e.message });
      return reply.code(500).send({ message:"Не удалось открыть или сохранить черновик. Проверьте права и свободное место." });
    }
  });
  return async () => ({db:initialize((await import("node:sqlite")).DatabaseSync),queue:queue!});
}
