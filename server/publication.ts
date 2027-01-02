import type { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual as same } from "node:util";
import type { Progress, Stage } from "../src/publication.ts";
import type { ReleaseDraft } from "../src/releaseDraft.ts";
import type { Review } from "../src/releaseReview.ts";
import { DraftError, draftSources } from "./draftSources.ts";
import { verifyContract } from "./releaseAnalysis.ts";
import { fingerprint, projection, Reviews } from "./releaseReview.ts";
import { repository, Failure, runner } from "./publishing.ts";
import { snapshot } from "./publicationReview.ts";
import { recover } from "./recoverPublished.ts";
import { beginRecovery, inspectRecovery, uncertainWrite } from "./publicationRecovery.ts";
import { canResolve } from "../src/publication.ts";
import { Changed, Closed, MainChanged, Stop, hash } from "./publicationGuard.ts";
export { Changed, Stop, hash } from "./publicationGuard.ts";
import { buildRelease, GitHub } from "./releaseRemote.ts";

import { DesktopBridge, ExistingEdition, type DesktopReceipt, type DesktopProof, keyFor } from "./desktopBridge.ts";
import { DesktopStore } from "./desktopExport.ts";

export type Evidence = {
  sha: string;
  files: string[];
  entry: Review["entry"];
  assets: Review["assets"];
  routes: string[];
};
export type Job = Progress & {
  approval: NonNullable<ReleaseDraft["approval"]>;
  assignment: string;
  branch: string;
  created: number;
  updated: number;
  due: number;
  // Old rows used attempts for both waits and errors. Conservatively count them as polls.
  polls: number;
  failures: number;
  cycles: number;
  snapshot?: ReturnType<typeof snapshot>;
  slot?: string;
  replaced?: boolean;
  requestingPR?: boolean;
  proof?: Evidence | DesktopProof;
  desktop?: DesktopReceipt;
  activationStarted?: string;
  decision?: {at:string; previous:Stage; priorMessage?:string; recovery?:Job["recovery"]; head:string; merge:string; main:string; revision?:string; deployment?:number; reason:string; token:string};
  divergence?: { head: string; merge?: string };
  pushed?: boolean;
};
const terminal = new Set<Stage>(["failed", "live", "cancelled", "review","archived"]);
export function initQueue(db: DatabaseSync) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS publication_pause(singleton INTEGER PRIMARY KEY CHECK(singleton=1));"+
    "CREATE TABLE IF NOT EXISTS identities(id TEXT PRIMARY KEY,body TEXT NOT NULL);" +
    "CREATE TABLE IF NOT EXISTS publications(id TEXT PRIMARY KEY,draft TEXT,revision INTEGER,body TEXT,checksum TEXT,UNIQUE(draft,revision))",
  );
}
// A renewed consent replaces the operation, not its position in the FIFO.
function pending(all: Job[]) {
  const order = new Map(all.map((j,i)=>[j.id,i]));
  return all.filter(j=>!j.replaced && (!terminal.has(j.stage) || j.stage==="failed" || j.needsConsent || j.reconcile))
    .sort((a,b)=>order.get(a.slot ?? a.id)! - order.get(b.slot ?? b.id)!);
}
export function enqueue(db: DatabaseSync, d: Pick<ReleaseDraft,"draftId"|"approval">, assignment: string, title: string, review?: Review, desktop?:DesktopReceipt) {
  const approval = d.approval!,
    id = randomUUID(),
    now = Date.now();
  if (!approval.mode || hash(assignment) !== approval.assignmentHash)
    throw new DraftError("Подтвердите режим выпуска.");
  const previous = pending(jobs(db)).find(x=>x.draftId===d.draftId);
  if (previous && !previous.needsConsent) throw new DraftError("Выпуск уже в очереди.",409);
  const j: Job = {
    desktop,
    snapshot: review && snapshot(review),
    requestingPR: false,
    slot: previous && (previous.slot ?? previous.id),
    id,
    draftId: d.draftId,
    title,
    approval,
    assignment,
    mode: approval.mode,
    branch: "release/" + id,
    stage: "preparing",
    created: now,
    updated: now,
    due: 0,
    polls: 0,
    failures: 0,
    cycles: 0,
  };
  const body = JSON.stringify(j);
  db.prepare("INSERT INTO publications VALUES(?,?,?,?,?)").run(
    id,
    j.draftId,
    approval.revision,
    body,
    hash(body),
  );
  if (previous) {
    previous.replaced = true;
    save(db, previous);
  }
  return id;
}
export function enqueueDesktop(db:DatabaseSync, desktop:DesktopReceipt) {
  const {draft,result}=desktop;
  const assignment=JSON.stringify(result);
  db.exec("BEGIN IMMEDIATE");
  try {
    const id=enqueue(db,{draftId:keyFor(draft.id),approval:{
      repository,mode:"manual",rights:true,publicOnly:true,revision:draft.revision,at:new Date().toISOString(),
      base:result.base,reviewId:result.reviewId,assignmentHash:hash(assignment),content:hash(JSON.stringify(desktop))
    }},assignment,draft.title,undefined,desktop);
    db.exec("COMMIT");
    return id;
  } catch(e){ db.exec("ROLLBACK"); throw e }
}
export function jobs(db: DatabaseSync): Job[] {
  return db
    .prepare("SELECT * FROM publications ORDER BY rowid")
    .all()
    .map((row) => {
      const body = String(row.body);
      if (hash(body) === row.checksum) {
        const j = JSON.parse(body) as Job;
        if (
          j.id === row.id &&
          j.draftId === row.draft &&
          j.branch === "release/" + j.id &&
          j.approval.revision === row.revision
        ) {
          const { attempts, ...current } = j as Job & { attempts?: number };
          return {
            ...current,
            polls: j.polls ?? attempts ?? 0,
            failures: j.failures ?? 0,
            cycles: j.cycles ?? 0,
          };
        }
      }
      throw new DraftError(
        "Повреждена очередь выпусков. Отправка остановлена. Восстановите резервную копию.",
        422,
      );
    });
}
export function save(db: DatabaseSync, j: Job) {
  j.updated = Date.now();
  const body = JSON.stringify(j);
  db.prepare("UPDATE publications SET body=?,checksum=? WHERE id=?").run(body, hash(body), j.id);
}
export function lockedDrafts(db: DatabaseSync) {
  return new Set(
    jobs(db)
      .filter((j) => !terminal.has(j.stage) || j.stage === "failed" || j.stage === "live" || j.stage === "archived" || j.reconcile)
      .map((j) => j.draftId),
  );
}
export function authorize(j: Job, d: ReleaseDraft, assignment: unknown) {
  const a = j.approval;
  if (
    !same(d.approval, a) ||
    a.repository !== repository ||
    !["auto", "manual"].includes(j.mode) ||
    a.mode !== j.mode ||
    a.publicOnly !== true ||
    a.rights !== true ||
    d.draftId !== j.draftId ||
    d.revision !== a.revision + 1 ||
    a.content !== fingerprint(d) ||
    assignment !== j.assignment ||
    a.assignmentHash !== hash(j.assignment)
  )
    throw new Changed("Подтверждение или назначение работ изменилось.");
}
export class Queue {
  private reviews: Reviews;
  private active?: { id: string; controller: AbortController };
  private timer?: NodeJS.Timeout;
  private task?: Promise<void>;
  private stopped = false;
  private storageError = false;
  // A stale approval may be revoked behind another stale approval, but no
  // publication or branch creation can pass the owner at the front.
  private probeDone = new Set<string>();
  paused() { return !!this.db.prepare("SELECT 1 FROM publication_pause").get(); }
  private next() {
    if (this.paused()) return;
    const line = pending(jobs(this.db)), first = line[0];
    if (!first || first.recovery?.paused) return;
    if (!terminal.has(first.stage)) return { job:first, probe:false };
    if (!first.needsConsent) return;
    const candidate = line.find(j=>!j.needsConsent);
    if (candidate?.stage==="preparing" && !candidate.exposed &&
        candidate.approval.base===first.approval.base && !this.probeDone.has(candidate.id))
      return {job:candidate, probe:true};
  }
  constructor(
    private db: DatabaseSync,
    private read: (id: string) => ReleaseDraft,
    private dir: string,
    private batches: string,
    private root?: string,
    private remote = new GitHub(),
    private desktop = new DesktopBridge(new DesktopStore(dir),batches),
  ) {
    this.reviews = new Reviews(root);
  }
  // Wake on enqueue, retry, cancellation or startup. A terminal queue has no timer.
  start() {
    if (this.stopped || this.storageError || this.task) return;
    clearTimeout(this.timer);
    this.task = this.tick()
      .catch(() => {
        this.storageError = true;
      })
      .finally(() => {
        this.task = undefined;
        if (this.stopped || this.storageError) return;
        try {
          const next = this.next()?.job;
          if (next) this.timer = setTimeout(() => this.start(), Math.max(500, next.due - Date.now())).unref();
        } catch {
          // A damaged queue is reported by list(). Never run remote actions on unverified data.
        }
      });
  }
  async close() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.active?.controller.abort();
    this.auditController?.abort();
    await Promise.all([this.task, this.manualTask,this.audit?.catch(()=>{})]);
    await this.reviews.close();
  }
  list(): Progress[] {
    if (this.storageError)
      throw new DraftError("Очередь остановлена. Проверьте локальную базу и перезапустите NeuroStudio.", 422);
    const all=jobs(this.db), line=pending(all);
    const paused=this.paused();
    const inQueue = new Set(line);
    const history = all.reverse().filter(j => !j.replaced && !inQueue.has(j));
    return [...line,...history].map((j,i)=>{
      const { id, draftId, title, mode, stage, message, pr, ci, deployment, links, exposed, merged, resume }=j;
      const waiting=i>0 && i<line.length;
      const head=line[0];
      return {
        orientation:j.desktop ? "desktop" : "mobile",
        paused: paused || undefined,
        position:i<line.length ? i+1 : undefined,
        blocker:waiting ? { orientation:head.desktop?"desktop":"mobile", id:head.id, draftId:head.draftId, title:head.title, stage:head.stage, pr:head.pr,
          merged:head.merged, exposed:head.exposed, resume:head.resume, needsConsent:head.needsConsent } : undefined,
        needsConsent:j.needsConsent,
        reconcile:j.reconcile,
        recovery:j.recovery,
        branch:j.recovery ? j.branch : undefined,
        resume,
        id,
        draftId,
        title,
        mode,
        stage: waiting ? "queued" : stage,
        message: waiting ? undefined : message,
        pr,
        ci,
        deployment,
        links,
        exposed,
        merged,
      };
    });
  }
  private audit?: ReturnType<typeof recover>;
  private auditController?:AbortController;
  async auditPublication(id:string,action:string,token?:string) {
    if(this.active || this.manualTask || this.audit || this.stopped || this.storageError)
      throw new DraftError("Сейчас выполняется проверка. Повторите позже.",409);
    this.auditController=new AbortController();
    try {
      this.audit=recover(this.db,this.remote,id,action,token,
        AbortSignal.any([this.auditController.signal,AbortSignal.timeout(180000)]));
      return await this.audit;
    }finally{
      this.audit=undefined;
      this.auditController=undefined;
    }
  }
  private manualTask?: Promise<void>;
  private async checkNow(j: Job, action: string) {
    if (this.active || this.manualTask || this.stopped)
      throw new DraftError("Сверка уже выполняется. Обновите список.",409);
    this.manualTask = this.tick(undefined, {id:j.id, action});
    try {
      await this.manualTask;
      const saved = jobs(this.db).find(x => x.id === j.id);
      if (saved?.recovery?.open && action === "cancel")
        throw new DraftError(saved.message!,409);
    } finally {
      this.manualTask = undefined;
    }
  }
  command(id: string, action: string) {
    const all = jobs(this.db);
    const j = all.find(x => x.id === id);
    const stale = () => new DraftError("Состояние уже изменилось. Обновите список.",409);
    if (!j || j.replaced || this.stopped || this.storageError || this.audit) throw stale();
    if(action==="resumeQueue" && this.paused() && pending(all)[0]?.id===id && !this.active){
      this.db.exec("DELETE FROM publication_pause");
      return;
    }
    if (action === "verify" || action === "resolve") {
      if (pending(all)[0]?.id !== id || !j.recovery?.paused ||
          (action === "resolve" && !canResolve(j.recovery,j.pr))) throw stale();
      return this.checkNow(j, action);
    }
    if (action === "retry" && j.stage === "failed" && j.resume) {
      j.stage = j.resume;
      j.due = 0;
      j.polls = j.failures = j.cycles = 0;
      delete j.message;
      save(this.db, j);
      return;
    }
    if (action !== "cancel" || j.merged ||
        (terminal.has(j.stage) && j.stage !== "failed" && !j.needsConsent && !j.reconcile)) throw stale();

    if (j.recovery?.cancelling) {
      if (j.recovery.open) return this.checkNow(j, action);
      throw new DraftError("Отмена уже ожидает сверки с GitHub.",409);
    }
    const running = this.active?.id === id;
    if (j.exposed || j.proof || j.requestingPR || j.pr || j.pushed || j.reconcile || j.recovery) {
      // Persist cancellation BEFORE stopping in-flight I/O. Its late response
      // cannot write over this state, and only the single worker can inspect it.
      beginRecovery(j,true);
      save(this.db,j);
      if (running) {
        this.active!.controller.abort();
        return;
      }
      if (!this.active && pending(all)[0]?.id === id) return this.checkNow(j,action);
      return;
    }
    if (running) this.active!.controller.abort();
    this.finish(j,"cancelled","Отправка остановлена.");
  }
  private finish(j: Job, stage: Stage, message: string) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const d = j.desktop ? undefined : this.read(j.draftId);
      if (d && same(d.approval, j.approval)) {
        d.approval = null;
        d.revision++;
        d.updatedAt = new Date().toISOString();
        const body = JSON.stringify(d);
        this.db
          .prepare("UPDATE drafts SET body=?,checksum=?,revision=? WHERE id=?")
          .run(body, hash(body), d.revision, d.draftId);
      }
      if (stage === "cancelled") delete j.needsConsent;
      delete j.recovery;
      if (j.needsConsent)
        this.db.prepare("DELETE FROM identities WHERE id=? AND body=?").run(j.draftId,j.assignment);
      j.stage = stage;
      j.message = message;
      save(this.db, j);
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  protected async check(j: Job, signal: AbortSignal) {
    const d = this.read(j.draftId);
    authorize(j, d, this.db.prepare("SELECT body FROM identities WHERE id=?").get(j.draftId)?.body);
    projection(d);
    await verifyContract(d.metadata!, this.root);
    const source = await draftSources(this.dir, this.batches, d.collectionId);
    if (Object.keys(await source.verify(d.picks)).length)
      throw new Changed("Изображения изменены или недоступны.");
    signal.throwIfAborted();
    authorize(
      j,
      this.read(j.draftId),
      this.db.prepare("SELECT body FROM identities WHERE id=?").get(j.draftId)?.body,
    );
    return { d, source };
  }
  protected async prepare(j: Job, signal: AbortSignal) {
    if(j.desktop) return this.desktop.activate(j,signal,async()=>{
      const state=await this.remote.inspect(j,signal);
      if(state.head || state.pr) throw new Changed("Ветка уже занята. Проверьте GitHub.");
      await this.remote.permissions(j,signal);
    },(tree,proof)=>this.push(tree,j,proof,signal), () => {
      // Persist before the CLI can write. A crash here requires fresh consent.
      if (j.activationStarted) throw new Changed("Активация уже начата. Повторите предпросмотр.");
      j.activationStarted = j.approval.reviewId;
      save(this.db, j);
    });
    const { d, source } = await this.check(j, signal);
    await this.reviews.prepare(d, source.selectedBytes, j.assignment, signal, async (tree, folder, r) => {
      if (r.base !== j.approval.base) throw new MainChanged("Изменилась main. Подтвердите новый просмотр.");
      if (r.reviewId !== j.approval.reviewId || (j.snapshot && !same(j.snapshot,snapshot(r))))
        throw new Changed("Результат проверки изменился.");
      await this.check(j, signal);
      const proof = await buildRelease(tree, folder, r, projection(d), signal);
      await this.check(j, signal);
      await this.remote.permissions(j, signal);
      const state = await this.remote.inspect(j, signal);
      if (state.head || state.pr) throw new Changed("Ветка уже занята. Проверьте GitHub.");
      await this.check(j, signal);
      signal.throwIfAborted();
      await this.remote.permissions(j, signal);
      signal.throwIfAborted();
      await this.push(tree, j, proof, signal);
      await runner(signal)("git", ["switch", "--detach", r.base], tree, "workspace");
    }, j.approval.base);
  }
  protected async push(tree: string, j: Job, proof: Evidence | DesktopProof, signal: AbortSignal) {
    signal.throwIfAborted();
    j.proof = proof;
    j.stage = "creating";
    j.exposed = true;
    save(this.db, j);
    await this.remote.push(tree, j, signal);
    signal.throwIfAborted();
    j.pushed = true;
    save(this.db, j);
  }
  async tick(now?: number, requested?: {id:string; action:string}) {
    if (this.active || this.stopped || this.audit) return;
    const next=requested ? {job:pending(jobs(this.db))[0],probe:false} : this.next();
    const j=next?.job;
    if (!j || (requested ? j.id !== requested.id : j.due > (now ?? Date.now()))) return;
    const controller = new AbortController(),
      s = controller.signal;
    this.active = { id: j.id, controller };
    const before = j.stage;
    try {
      delete j.message;
      if (next.probe) {
        this.probeDone.add(j.id);
        try {
          await this.remote.inspect(j,s);
          await this.remote.permissions(j,s);
        } catch(e) {
          if (e instanceof MainChanged) throw e;
        }
        return;
      }
      if (!j.recovery && uncertainWrite(j)) beginRecovery(j,false);
      if (j.recovery) {
        const outcome = await inspectRecovery(j,this.remote,s,!!requested && requested.action !== "cancel",
          requested?.action === "resolve",now);
        if (s.aborted) return;
        if (outcome === "cancel")
          this.finish(j,"cancelled",j.divergence
            ? "PR закрыт без слияния. Обнаружено расхождение SHA. Ветка и файлы могут оставаться публичными."
            : "Отправка остановлена. Ветка и файлы могут оставаться публичными.");
        else if (outcome === "closed")
          this.finish(j,"review","PR закрыт без слияния. Проверьте выпуск перед новой отправкой.");
        else save(this.db,j);
        return;
      }
      await this.advance(j, s);
      if (s.aborted) return;
      j.failures = 0;
      j.polls = j.stage === before ? j.polls + 1 : 0;
      if (!terminal.has(j.stage) && j.polls >= (j.stage === "waiting" ? 120 : 24))
        throw new Stop("Время ожидания истекло. Повторите проверку.");
    } catch (e) {
      if (s.aborted) return;
      if (j.recovery) throw e;
      if (uncertainWrite(j)) {
        beginRecovery(j,false);
        save(this.db,j);
        return;
      }
      if (e instanceof Changed || (e instanceof DraftError && !e.message.includes("GitHub"))) {
        if (j.merged) {
          j.resume = "deploying";
          j.stage = "failed";
          j.message = e.message;
          save(this.db,j);
          return;
        }
        if (j.exposed && !(e instanceof Closed)) {
          // Until GitHub proves closure, retain the evidence and lock the draft.
          j.reconcile=true;
          j.stage="review";
          j.message=j.divergence ? e.message : e.message+" Проверьте PR. Закройте его без слияния либо проверьте итог слияния.";
          save(this.db,j);
          return;
        }
        if (e instanceof MainChanged || (j.desktop && !(e instanceof Closed) && !(e instanceof ExistingEdition))) j.needsConsent=true;
        this.finish(j, "review", e.message);
        return;
      }
      if (e instanceof Stop && j.stage === "checking") j.ci = "Проверки не завершены успешно";
      if (e instanceof Stop && j.stage === "deploying") j.deployment = "Статус сайта не подтверждён";
      j.message =
        e instanceof Stop || e instanceof Failure || e instanceof DraftError
          ? e.message
          : "Не удалось проверить публикацию. Проверьте сеть и повторите.";
      const permanent =
        e instanceof Stop ||
        (e instanceof Failure && ["rights", "auth", "limit", "deps", "cli", "protocol"].includes(e.code));
      if (!permanent) j.failures++;
      if (permanent || j.failures >= 6) {
        if (!permanent && j.failures >= 6)
          j.message =
            "Не удалось восстановить соединение после шести попыток. Проверьте сеть и повторите проверку.";
        j.resume = j.stage;
        j.stage = "failed";
      }
    } finally {
      this.active = undefined;
    }
    if (!s.aborted) {
      // Bound even alternating errors and CI state changes across a restart.
      if (++j.cycles >= 720 && !terminal.has(j.stage)) {
        j.resume = j.stage;
        j.stage = "failed";
        j.message = "Время ожидания истекло. Повторите проверку.";
      }
      const delay = terminal.has(j.stage)
        ? 0
        : j.failures
          ? Math.min(60000, 3000 * 2 ** j.failures)
          : before !== j.stage
            ? 0
            : Math.min(j.stage === "waiting" ? 300000 : 60000, 3000 * 2 ** j.polls);
      j.due = (now !== undefined && Number.isFinite(now) ? now : Date.now()) + delay;
      if (j.failures && !terminal.has(j.stage))
        j.message = "Связь прервалась. Повторим автоматически через " + delay / 1000 + " с.";
      save(this.db, j);
    }
  }
  private async advance(j: Job, s: AbortSignal) {
    const g = this.remote;
    if (j.merged) {
      const result = await g.live(j, s);
      j.deployment = result.message;
      if (result.links) {
        j.links = result.links;
        j.stage = "live";
      }
      return;
    }
    const state = await g.inspect(j, s);
    s.throwIfAborted();
    if (state.pr) j.pr = state.pr;
    if (state.merged) {
      j.merged = state.merged;
      j.stage = "deploying";
      return;
    }
    await g.permissions(j, s);
    if (!state.head) {
      if (j.pushed || j.pr) throw new Changed("Ветка удалена. Проверьте изменения.");
      return this.prepare(j, s);
    }
    if (!j.proof || state.head !== j.proof.sha) throw new Changed("Изменился состав ветки.");
    j.pushed = true;
    if (!state.pr) {
      if(j.desktop) await this.desktop.check(j,s);
      else await this.check(j, s);
      await g.permissions(j,s);
      s.throwIfAborted();
      j.requestingPR = true;
      save(this.db,j);
      j.pr = await g.create(j, s);
      j.stage = "checking";
      return;
    }
    j.ci = await g.ci(j, s);
    if (j.ci !== "Проверки пройдены") {
      j.stage = "checking";
      return;
    }
    if (j.desktop || j.mode === "manual") {
      j.stage = "waiting";
      return;
    }
    await this.check(j, s);
    await g.permissions(j, s);
    const last = await g.inspect(j, s);
    if (last.merged) {
      j.merged = last.merged;
      j.stage = "deploying";
      return;
    }
    if (!last.clean || last.head !== j.proof.sha || last.pr !== j.pr)
      throw new Changed("Слияние заблокировано. Проверьте конфликт и правила ветки.");
    const confirmed = await g.ci(j, s);
    if (confirmed !== j.ci) {
      j.stage = "checking";
      j.ci = confirmed;
      return;
    }
    await this.check(j, s);
    await g.permissions(j, s);
    s.throwIfAborted();
    j.merged = await g.merge(j, s);
    if (!j.merged) {
      j.stage = "waiting";
      j.message =
        "Автослияние недоступно. GitHub не гарантирует неизменность основной ветки. Проверьте и объедините PR вручную.";
      return;
    }
    j.stage = "deploying";
  }
}
