import { randomUUID, createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { FastifyInstance } from "fastify";
import type { ReleaseDraft, DraftSummary } from "../src/releaseDraft.ts";
import { DraftError, draftSources, positive, validId } from "./draftSources.ts";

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
  list: [], create:["collectionId"], open:["draftId"],
  duplicate:["draftId","revision"], delete:["draftId","revision"],
  select:["draftId","revision","frame","variant"], remove:["draftId","revision","frame"],
  cover:["draftId","revision","frame"], move:["draftId","revision","frame","direction"],
};
type Command = { action:keyof typeof actions; collectionId:string; draftId:string; revision:number;
  frame:number; variant:number; direction:number };

function command(input: unknown): Command {
  const cmd = input as Command;
  if (!cmd || typeof cmd.action !== "string" || !Object.hasOwn(actions,cmd.action)) throw invalid();
  const keys: string[] = actions[cmd.action];
  if (Object.keys(cmd).length !== keys.length + 1 || !keys.every(key => Object.hasOwn(cmd,key)) ||
      (keys.includes("draftId") && (typeof cmd.draftId !== "string" || !/^[a-f0-9-]{36}$/.test(cmd.draftId))) ||
      (keys.includes("collectionId") && !validId(cmd.collectionId)) ||
      (keys.includes("revision") && !positive(cmd.revision)) ||
      (keys.includes("frame") && !positive(cmd.frame)) || (keys.includes("variant") && !positive(cmd.variant)) ||
      (keys.includes("direction") && ![1,-1].includes(cmd.direction))) throw invalid();
  return cmd;
}

function summaries(db: DatabaseSync): DraftSummary[] {
  return (db.prepare("SELECT * FROM drafts ORDER BY rowid DESC").all() as Row[]).map(row => {
    try {
      const { draftId,collectionId,updatedAt,status,picks,revision } = decode(row);
      return { draftId,collectionId,updatedAt,status,count:picks.length,revision };
    } catch {
      return { draftId:row.id,collectionId:"",updatedAt:"",count:0,revision:row.revision,status:"blocked" as const,broken:true };
    }
  }).sort((a,b) => b.updatedAt.localeCompare(a.updatedAt));
}

async function execute(db: DatabaseSync, dir: string, batches: string, cmd: Command) {
  const { action,draftId,revision,frame } = cmd;
  if (action === "list") return summaries(db);
  if (action === "delete") {
    if (!db.prepare("DELETE FROM drafts WHERE id=? AND revision=?").run(draftId,revision).changes) throw conflict();
    return { deleted:true };
  }
  let draft: ReleaseDraft;
  const now = new Date().toISOString();
  if (action === "create") {
    draft = { schema:1, draftId:randomUUID(), revision:1, collectionId:cmd.collectionId, createdAt:now,
      updatedAt:now, manual:true, privacy:"unknown", pendingBest:[], status:"empty", approval:null, picks:[], cover:null };
  } else {
    const row = db.prepare("SELECT * FROM drafts WHERE id=?").get(draftId) as Row | undefined;
    if (!row) throw new DraftError("Черновик удалён. Вернитесь к списку.",404);
    draft = decode(row);
    if (action !== "open" && revision !== draft.revision) throw conflict();
  }

  const source = await draftSources(dir,batches,draft.collectionId);
  if (action === "create") {
    Object.assign(draft,await source.initial());
    draft.cover = draft.picks[0]?.frame ?? null;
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
        if (draft.cover === frame) draft.cover = picks[0]?.frame ?? null;
      } else if (!draft.pendingBest.some(p => p.frame === frame)) throw invalid();
    } else {
      if (i < 0) throw invalid();
      if (action === "cover") draft.cover = frame;
      else {
        const j = i + cmd.direction;
        if (!picks[j]) throw invalid();
        [picks[i],picks[j]] = [picks[j],picks[i]];
      }
    }
    if (action === "select" || action === "remove")
      draft.pendingBest = draft.pendingBest.filter(p => p.frame !== frame);
  }

  const problems = await source.verify(draft.picks);
  const status = draft.pendingBest.length || Object.keys(problems).length ? "blocked" : draft.picks.length ? "draft" : "empty";
  if (action !== "open" || draft.status !== status || (status !== "draft" && draft.approval !== null)) {
    draft.status = status;
    draft.approval = null;
    draft.updatedAt = now;
    const insert = action === "create" || action === "duplicate";
    if (!insert) draft.revision++;
    const body = JSON.stringify(draft);
    // Single-statement compare-and-swap after file I/O. Never hold a SQLite lock while decoding PNGs.
    const hash = digest(body);
    if (action === "duplicate") {
      if (!db.prepare("INSERT INTO drafts(id,revision,body,checksum) SELECT ?,?,?,? FROM drafts WHERE id=? AND revision=?")
        .run(draft.draftId,1,body,hash,draftId,revision).changes) throw conflict();
    } else if (action === "create") {
      db.prepare("INSERT INTO drafts(id,revision,body,checksum) VALUES(?,?,?,?)").run(draft.draftId,1,body,hash);
    } else if (!db.prepare("UPDATE drafts SET revision=?,body=?,checksum=? WHERE id=? AND revision=?")
      .run(draft.revision,body,hash,draftId,draft.revision-1).changes) throw conflict();
  }
  return { draft,options:source.options,problems };
}

export function draftRoutes(app: FastifyInstance, dir: string, batches: string) {
  let db: DatabaseSync | undefined;
  app.addHook("onClose",async () => { db?.close(); });
  app.post("/api/drafts",async (req,reply) => {
    if (req.headers.origin !== "http://" + req.headers.host) return reply.code(403).send();
    try {
      const cmd = command(req.body);
      const { DatabaseSync } = await import("node:sqlite");
      if (!db) {
        const folder = dirname(resolve(dir));
        mkdirSync(folder,{ recursive:true });
        db = new DatabaseSync(join(folder,"release-drafts.sqlite"));
        db.exec("PRAGMA busy_timeout=2000; CREATE TABLE IF NOT EXISTS drafts(id TEXT PRIMARY KEY, revision INTEGER NOT NULL, body TEXT NOT NULL, checksum TEXT NOT NULL)");
      }
      return await execute(db,dir,batches,cmd);
    } catch (e) {
      if (e instanceof DraftError) return reply.code(e.status).send({ message:e.message });
      return reply.code(500).send({ message:"Не удалось открыть или сохранить черновик. Проверьте права и свободное место." });
    }
  });
}
