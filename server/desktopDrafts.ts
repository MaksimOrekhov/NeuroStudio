import type { FastifyInstance, FastifyReply } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import type { Readable } from "node:stream";
import { randomUUID } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { mkdir, readFile } from "node:fs/promises";
import yazl from "yazl";
import { desktopBlock, type DesktopDraft, type DesktopReview } from "../src/desktopEdition.ts";
import { DesktopError, type DesktopStore } from "./desktopExport.ts";
import { main } from "./releaseReview.ts";
import { DraftError } from "./draftSources.ts";
import { checkDraft, digest, desktopSource, prepareEdition, type Package } from "./desktopEdition.ts";

type Command = {
  action: "list" | "save" | "delete" | "review" | "confirm" | "publish";
  draft: DesktopDraft;
  reviewId?: string;
  rights?: boolean;
  publicOnly?: boolean;
};
type Session = { review: DesktopReview; expires: number };
const expired = "Выпуск, файлы или main изменились либо проверка устарела. Проверьте выпуск заново.";
const conflict = "Черновик изменён. Откройте актуальную версию.";
function requireState(ok: unknown, reason = expired): asserts ok {
  if (!ok) throw new DesktopError(reason);
}

export function desktopFingerprint(
  d: DesktopDraft,
  base: string,
  reviewId: string,
  p: Pick<Package, "sources" | "edition">,
) {
  return digest(JSON.stringify([d, base, reviewId, p.sources, p.edition]));
}

function archive(p: Package) {
  const zip = new yazl.ZipFile();
  zip.addBuffer(Buffer.from(JSON.stringify(p.edition, null, 2) + "\n"), "edition.json");
  for (const [path, bytes] of p.files) zip.addBuffer(bytes, path, { compress: false });
  zip.end();
  return zip.outputStream as unknown as Readable;
}

// Local receipts are deliberately not mobile approvals, publication jobs or live proof.
export function desktopDraftRoutes(
  app: FastifyInstance,
  store: DesktopStore,
  batches: string,
  exclusive: (reply: FastifyReply, operation: (signal: AbortSignal) => Promise<unknown>) => Promise<unknown>,
  currentMain = main,
  build = prepareEdition,
) {
  const sessions = new Map<string, Session>();
  let db: DatabaseSync | undefined;
  const root = dirname(resolve(store.dir));
  async function database() {
    const { DatabaseSync } = await import("node:sqlite");
    await mkdir(root, { recursive: true });
    if (!db) {
      const conn = new DatabaseSync(join(root, "desktop-drafts.sqlite"));
      conn.exec(
        "PRAGMA busy_timeout=2000; CREATE TABLE IF NOT EXISTS desktop(id TEXT PRIMARY KEY, rev INTEGER NOT NULL, body TEXT NOT NULL, sha TEXT NOT NULL)",
      );
      db = conn;
    }
    return db;
  }
  app.addHook("onClose", async () => {
    sessions.clear();
    db?.close();
  });
  app.post<{ Body: Command }>("/api/desktop-drafts", async (req, reply) => {
    if (req.headers.origin !== "http://" + req.headers.host) return reply.code(403).send();
    reply.header("Cache-Control", "private, no-store");
    try {
      const { action, draft: d, reviewId, rights, publicOnly } = req.body;
      if (action === "publish") throw new DesktopError(desktopBlock);
      const conn = await database();
      if (action === "list")
        return conn
          .prepare("SELECT * FROM desktop ORDER BY rowid DESC")
          .all()
          .map((row) => {
            const body = String(row.body);
            requireState(digest(body) === row.sha, "Повреждён локальный черновик Desktop.");
            const saved = JSON.parse(body);
            checkDraft(saved);
            return saved as DesktopDraft;
          });
      const fresh = action === "save" && d?.id === "" && d.revision === 0;
      if (fresh) {
        d.id = randomUUID();
        d.revision = 1;
      }
      checkDraft(d);
      const match = () => {
        const row = conn.prepare("SELECT rev,sha FROM desktop WHERE id=?").get(d.id);
        requireState(
          row?.rev === d.revision && (action === "save" || row.sha === digest(JSON.stringify(d))),
          conflict,
        );
      };
      if (!fresh) match();
      if (action === "delete") {
        conn.prepare("DELETE FROM desktop WHERE id=? AND rev=?").run(d.id, d.revision);
        sessions.delete(d.id);
        return { deleted: true };
      }
      if (action === "save") {
        const hashes = new Set<string>();
        for (const w of d.works) {
          const { file } = await desktopSource(store.dir, batches, w);
          const hash = digest(await readFile(join(store.dir, w.collection, file)));
          requireState(!hashes.has(hash), "Одна работа добавлена дважды.");
          hashes.add(hash);
        }
        if (!fresh) d.revision++;
        const body = JSON.stringify(d);
        if (fresh) conn.prepare("INSERT INTO desktop VALUES(?,?,?,?)").run(d.id, d.revision, body, digest(body));
        else
          requireState(
            conn
              .prepare("UPDATE desktop SET rev=?,body=?,sha=? WHERE id=? AND rev=?")
              .run(d.revision, body, digest(body), d.id, d.revision - 1).changes,
            conflict,
          );
        sessions.delete(d.id);
        return d;
      }
      requireState(action === "review" || action === "confirm", "Неизвестная операция Desktop.");
      return await exclusive(reply, async (signal) => {
        for (const [id, s] of sessions) if (s.expires <= Date.now()) sessions.delete(id);
        const previous = sessions.get(d.id);
        const confirm = action === "confirm";
        if (confirm) {
          requireState(
            previous &&
              previous.review.reviewId === reviewId &&
              previous.review.revision === d.revision &&
              previous.expires > Date.now() &&
              rights === true &&
              publicOnly === true,
          );
        }
        sessions.delete(d.id);
        const base = await currentMain(signal);
        if (confirm) requireState(previous?.review.base === base);
        const p = await build(store, batches, d, signal, confirm ? previous?.review : undefined);
        const token = confirm ? previous!.review.reviewId : randomUUID();
        const fingerprint = desktopFingerprint(d, base, token, p);
        requireState(base === (await currentMain(signal)));
        // Repeat source checks after slow workers and network I/O, before issuing any receipt.
        for (const [i, w] of d.works.entries()) {
          const source = await desktopSource(store.dir, batches, w);
          const prior = p.sources[i];
          requireState(
            prior.file === source.file &&
              prior.privacy === source.privacy &&
              source.content === p.edition.works[i].content &&
              digest(await readFile(join(store.dir, w.collection, source.file))) === prior.sha256,
          );
        }
        signal.throwIfAborted();
        match();
        if (confirm) {
          requireState(previous?.review.fingerprint === fingerprint && previous.expires > Date.now());
          reply
            .type("application/zip")
            .header("Content-Disposition", 'attachment; filename="desktop-edition.zip"');
          return archive(p);
        }
        const review: DesktopReview = {
          reviewId: token,
          base,
          revision: d.revision,
          fingerprint,
          sources: p.sources,
          edition: p.edition,
        };
        sessions.set(d.id, { review, expires: Date.now() + 15 * 60_000 });
        return review;
      });
    } catch (e) {
      return reply
        .code(409)
        .send({
          error:
            e instanceof DesktopError || e instanceof DraftError
              ? e.message
              : (e as NodeJS.ErrnoException)?.code === "ENOSPC"
                ? "Недостаточно места."
                : "Проверьте доступность файлов и черновика Desktop.",
        });
    }
  });
}
