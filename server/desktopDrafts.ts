import { projectRelease } from "./desktopEdition.ts";
import { publishingPremium } from "./desktopProtocol.ts";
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

import { keyFor, type DesktopBridge } from "./desktopBridge.ts";
import { enqueueDesktop, jobs, lockedDrafts } from "./publication.ts";
import { Changed, Stop } from "./publicationGuard.ts";
import { Failure } from "./publishing.ts";
import { serialize } from "./desktopProtocol.ts";
import { isDeepStrictEqual as same } from "node:util";
type Preview = Awaited<ReturnType<DesktopBridge["preview"]>>;
type Command = {
  action: "list" | "save" | "delete" | "review" | "confirm" | "publish" | "preview" | "dismiss";
  draft: DesktopDraft;
  reviewId?: string;
  base?: string;
  catalogSha256?: string;
  rights?: boolean;
  publicOnly?: boolean;
};
type Session = { review: DesktopReview; expires: number; site?: Preview };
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
  bridge?: DesktopBridge,
  publisher?: ReturnType<typeof import("./drafts.ts").draftRoutes>,
) {
  const sessions = new Map<string, Session>();
  const discard = (id: string) => {
    sessions.get(id)?.site?.stop();
    sessions.delete(id);
  };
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
    const cleanup = [...sessions.values()].map((s) => s.site?.disposed);
    for (const id of sessions.keys()) discard(id);
    await Promise.all(cleanup);
    db?.close();
  });
  app.post<{ Body: Command }>("/api/desktop-drafts", async (req, reply) => {
    if (req.headers.origin !== "http://" + req.headers.host) return reply.code(403).send();
    reply.header("Cache-Control", "private, no-store");
    try {
      const { action, draft: d, reviewId, rights, publicOnly } = req.body;
      if (action === "publish" && (!publisher || !bridge)) throw new DesktopError(desktopBlock);
      if (action === "dismiss") {
        if (reviewId && sessions.get(d.id)?.review.reviewId === reviewId) discard(d.id);
        return { closed: true };
      }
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
      const channel = publisher && !fresh ? await publisher() : undefined;
      const key = keyFor(d.id);
      const previousJob =
        channel &&
        jobs(channel.db)
          .reverse()
          .find((j) => j.draftId === key && !j.replaced);
      const unlocked = () => {
        if (!channel) return;
        requireState(
          !lockedDrafts(channel.db).has(key) && !(action === "delete" && previousJob?.needsConsent),
          "Этот черновик занят выпуском. Проверьте очередь перед изменением.",
        );
      };
      if (
        action === "publish" &&
        reviewId &&
        previousJob?.desktop?.result.reviewId === reviewId &&
        previousJob.approval.revision === d.revision &&
        !previousJob.needsConsent &&
        previousJob.stage !== "cancelled"
      )
        return { publicationId: previousJob.id };
      if (!fresh) {
        match();
        unlocked();
      }
      if (action === "delete") {
        conn.prepare("DELETE FROM desktop WHERE id=? AND rev=?").run(d.id, d.revision);
        discard(d.id);
        return { deleted: true };
      }
      if (action === "save") {
        const hashes = new Set<string>();
        for (const w of d.works) {
          const { file,premium } = await desktopSource(store.dir, batches, w);
          const hash = digest(premium?.bytes ?? await readFile(join(store.dir, w.collection, file)));
          requireState(!hashes.has(hash), "Одна работа добавлена дважды.");
          hashes.add(hash);
        }
        if (!fresh) {
          unlocked();
          d.revision++;
        }
        const body = JSON.stringify(d);
        if (fresh)
          conn.prepare("INSERT INTO desktop VALUES(?,?,?,?)").run(d.id, d.revision, body, digest(body));
        else
          requireState(
            conn
              .prepare("UPDATE desktop SET rev=?,body=?,sha=? WHERE id=? AND rev=?")
              .run(d.revision, body, digest(body), d.id, d.revision - 1).changes,
            conflict,
          );
        discard(d.id);
        return d;
      }
      requireState(
        action === "review" || action === "confirm" || action === "preview" || action === "publish",
        "Неизвестная операция Desktop.",
      );
      return await exclusive(reply, async (signal) => {
        for (const [id, s] of sessions) if (s.expires <= Date.now()) discard(id);
        const previous = sessions.get(d.id);
        const publish = action === "publish";
        if (publish && d.works.some(w => w.version && w.version !== "original")) {
          const result = previous?.site?.result;
          requireState(publishingPremium() && result?.mode === "publish" && result.dryRun === false,
            "Premium QHD доступен только для проверки.");
          requireState(req.body.base === result.base && req.body.catalogSha256 === result.catalogSha256);
        }
        const confirm = action === "confirm" || publish;
        if (publish)
          requireState(previous?.site?.alive(), "Предпросмотр недоступен. Повторите проверку на сайте.");
        if (action === "confirm")
          requireState(!previous?.site, "Для ZIP нужна отдельная локальная проверка.");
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
        if (!publish) discard(d.id);
        const remote = async () =>
          currentMain(signal).catch((e) => {
            if (signal.aborted || publish || action === "preview") throw e;
            return "offline";
          });
        const base = await remote();
        if (confirm)
          requireState(
            previous?.review.base === base,
            "Изменилась main (" +
              previous?.review.base.slice(0, 8) +
              " → " +
              base.slice(0, 8) +
              "). Повторите предпросмотр.",
          );
        const p = await build(store, batches, d, signal, confirm ? previous?.review : undefined);
        let site: Preview | undefined;
        try {
          if (action === "preview") {
            requireState(bridge, desktopBlock);
            site = await bridge.preview(base, p, signal);
          }
          if (publish) {
            projectRelease(p, previous!.site!.availableThemes);
            await previous!.site!.validate(signal);
          }
          const token = confirm ? previous!.review.reviewId : (site?.result.reviewId ?? randomUUID());
          const fingerprint = desktopFingerprint(d, base, token, p);
          requireState(base === (await remote()), "Изменилась main. Повторите проверку выпуска.");
          // Repeat source checks after slow workers and network I/O, before issuing any receipt.
          for (const [i, w] of d.works.entries()) {
            const source = await desktopSource(store.dir, batches, w);
            const prior = p.sources[i];
            requireState(
              prior.file === source.file &&
                prior.privacy === source.privacy &&
                source.content === p.edition.works[i].content &&
                (!source.premium || source.approval===w.approval) && digest(source.premium?.bytes ?? await readFile(join(store.dir, w.collection, source.file))) === prior.sha256,
            );
          }
          signal.throwIfAborted();
          match();
          if (confirm) {
            requireState(previous?.review.fingerprint === fingerprint && previous.expires > Date.now());
            if (publish) {
              requireState(channel && previous.site?.alive() && sessions.get(d.id) === previous);
              unlocked();
              const publicationId = enqueueDesktop(channel.db, {
                draft: d,
                sources: p.sources,
                manifest: serialize(p.edition),
                result: previous.site!.result,
              });
              discard(d.id);
              channel.queue.start();
              return { publicationId };
            }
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
          if (site) {
            requireState(site.alive());
            const old = previousJob?.desktop;
            const changes: string[] = [];
            if (old) {
              if (old.result.revision !== site.result.revision)
                changes.push("Ревизия сайта " + old.result.revision + " → " + site.result.revision);
              if (old.result.base !== base)
                changes.push("main " + old.result.base.slice(0, 8) + " → " + base.slice(0, 8));
              if (!same(old.result.entry.release, site.result.entry.release))
                changes.push("Назначения выпуска, порядок или обложка");
              site.result.entry.works.forEach((w, i) => {
                const prior = old.result.entry.works[i];
                const fields: string[] = [];
                if (!prior || prior.slug !== w.slug)
                  fields.push((prior?.slug ?? "новая работа") + " → " + w.slug);
                if (prior?.title !== w.title || prior?.alt !== w.alt) fields.push("название или Alt");
                if (!same(old.sources[i], p.sources[i])) fields.push("источник №" + p.sources[i].variant);
                if (!same(prior?.downloads, w.downloads))
                  fields.push("файлы · 4K " + (w.downloads.uhd?.method ?? "выкл."));
                if (!same(prior, w) && !fields.length) fields.push("композиция или палитра");
                if (fields.length) changes.push("№" + (i + 1) + " · " + fields.join(" · "));
              });
            }
            review.site = { ...site.result, preview: site.preview, availableThemes:site.availableThemes, changes };
          }
          sessions.set(d.id, {
            review,
            site,
            expires: site ? Date.parse(site.preview.expiresAt) : Date.now() + 15 * 60_000,
          });
          return review;
        } catch (e) {
          site?.stop();
          if (publish) discard(d.id);
          throw e;
        }
      });
    } catch (e) {
      return reply.code(409).send({
        error:
          e instanceof DesktopError ||
          e instanceof DraftError ||
          e instanceof Changed ||
          e instanceof Stop ||
          e instanceof Failure
            ? e.message
            : (e as NodeJS.ErrnoException)?.code === "ENOSPC"
              ? "Недостаточно места."
              : "Проверьте доступность файлов и черновика Desktop.",
      });
    }
  });
}
