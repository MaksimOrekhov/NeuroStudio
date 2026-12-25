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
import { Changed, Stop, hash } from "./publicationGuard.ts";
export { Changed, Stop, hash } from "./publicationGuard.ts";
import { buildRelease, GitHub } from "./releaseRemote.ts";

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
  resume?: Stage;
  proof?: Evidence;
  pushed?: boolean;
};
const terminal = new Set<Stage>(["failed", "live", "cancelled", "review"]);
export function initQueue(db: DatabaseSync) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS publications(id TEXT PRIMARY KEY,draft TEXT,revision INTEGER,body TEXT,checksum TEXT,UNIQUE(draft,revision))",
  );
}
export function enqueue(db: DatabaseSync, d: ReleaseDraft, assignment: string, title: string) {
  const approval = d.approval!,
    id = randomUUID(),
    now = Date.now();
  if (!approval.mode || hash(assignment) !== approval.assignmentHash)
    throw new DraftError("Подтвердите режим выпуска.");
  const j: Job = {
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
  return id;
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
function save(db: DatabaseSync, j: Job) {
  j.updated = Date.now();
  const body = JSON.stringify(j);
  db.prepare("UPDATE publications SET body=?,checksum=? WHERE id=?").run(body, hash(body), j.id);
}
export function lockedDrafts(db: DatabaseSync) {
  return new Set(
    jobs(db)
      .filter((j) => !terminal.has(j.stage) || j.stage === "failed" || j.stage === "live")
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
  constructor(
    private db: DatabaseSync,
    private read: (id: string) => ReleaseDraft,
    private dir: string,
    private batches: string,
    private root?: string,
    private remote = new GitHub(),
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
          const next = jobs(this.db).find((x) => !terminal.has(x.stage));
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
    await this.task;
    await this.reviews.close();
  }
  list(): Progress[] {
    if (this.storageError)
      throw new DraftError("Очередь остановлена. Проверьте локальную базу и перезапустите NeuroStudio.", 422);
    return jobs(this.db)
      .reverse()
      .map(({ id, draftId, title, mode, stage, message, pr, ci, deployment, links, exposed, merged }) => ({
        id,
        draftId,
        title,
        mode,
        stage,
        message,
        pr,
        ci,
        deployment,
        links,
        exposed,
        merged,
      }));
  }
  command(id: string, action: string) {
    const j = jobs(this.db).find((x) => x.id === id);
    if (!j) throw new DraftError("Операция не найдена.");
    if (action === "retry" && j.stage === "failed" && j.resume) {
      j.stage = j.resume;
      j.due = 0;
      j.polls = j.failures = j.cycles = 0;
      delete j.message;
      save(this.db, j);
    } else if (action === "cancel" && !j.merged && (!terminal.has(j.stage) || j.stage === "failed")) {
      if (this.active?.id === id) this.active.controller.abort();
      this.finish(
        j,
        "cancelled",
        j.exposed
          ? "Ветка и файлы уже могут быть публичными. Проверьте PR и состояние слияния на GitHub."
          : "Отправка остановлена.",
      );
    } else throw new DraftError("Состояние уже изменилось. Обновите список.", 409);
  }
  private finish(j: Job, stage: Stage, message: string) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const d = this.read(j.draftId);
      if (same(d.approval, j.approval)) {
        d.approval = null;
        d.revision++;
        d.updatedAt = new Date().toISOString();
        const body = JSON.stringify(d);
        this.db
          .prepare("UPDATE drafts SET body=?,checksum=?,revision=? WHERE id=?")
          .run(body, hash(body), d.revision, d.draftId);
      }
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
    const { d, source } = await this.check(j, signal);
    await this.reviews.prepare(d, source.selectedBytes, j.assignment, signal, async (tree, folder, r) => {
      if (r.reviewId !== j.approval.reviewId || r.base !== j.approval.base)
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
      j.proof = proof;
      j.stage = "creating";
      j.exposed = true;
      save(this.db, j);
      await this.remote.push(tree, j, signal);
      signal.throwIfAborted();
      j.pushed = true;
      save(this.db, j);
      await runner(signal)("git", ["switch", "--detach", r.base], tree, "workspace");
    });
  }
  async tick(now?: number) {
    if (this.active) return;
    const j = jobs(this.db).find((x) => !terminal.has(x.stage));
    if (!j || j.due > (now ?? Date.now())) return;
    const controller = new AbortController(),
      s = controller.signal;
    this.active = { id: j.id, controller };
    const before = j.stage;
    try {
      delete j.message;
      await this.advance(j, s);
      j.failures = 0;
      j.polls = j.stage === before ? j.polls + 1 : 0;
      if (!terminal.has(j.stage) && j.polls >= (j.stage === "waiting" ? 120 : 24))
        throw new Stop("Время ожидания истекло. Повторите проверку.");
    } catch (e) {
      if (s.aborted) return;
      if (e instanceof Changed || (e instanceof DraftError && !e.message.includes("GitHub"))) {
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
      await this.check(j, s);
      j.pr = await g.create(j, s);
      j.stage = "checking";
      return;
    }
    j.ci = await g.ci(j, s);
    if (j.ci !== "Проверки пройдены") {
      j.stage = "checking";
      return;
    }
    if (j.mode === "manual") {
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
