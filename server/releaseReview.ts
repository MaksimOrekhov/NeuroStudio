import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { pipeline } from "node:stream/promises";
import { isDeepStrictEqual } from "node:util";
import type { DraftPick, ReleaseDraft } from "../src/releaseDraft.ts";
import { crop, effective, themeList, releaseFields, applicableFields, type Field, type Point } from "../src/releaseMetadata.ts";
import { downloadSize, issues, type Review } from "../src/releaseReview.ts";
import { MainChanged } from "./publicationGuard.ts";
import { DraftError } from "./draftSources.ts";
import { zipStream } from "./export.ts";
import { Failure, isolated, repository, runner, savedCapabilities } from "./publishing.ts";
import { validateValue } from "./releaseVision.ts";

export function fingerprint(d: ReleaseDraft) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        repository,
        "main",
        d.draftId,
        d.collectionId,
        d.picks,
        d.cover,
        d.publishedAt,
        d.metadata,
        d.privacy,
        ...(d.contentMode === "scenery" ? ["scenery"] : []),
      ]),
    )
    .digest("hex");
}

export function projection(d: ReleaseDraft) {
  const m = d.metadata,
    c = m?.contract?.catalog;
  if (!m || !c || d.status !== "draft" || issues(d).length)
    throw new DraftError("Заполните обязательные поля и проверьте исходники.");
  const values = (fields: Record<string, Field>, keys: string[]) =>
    Object.fromEntries(keys.map((k) => [k, validateValue(k, effective(fields[k]), c)]));
  const works = d.picks.map((p) => {
    const w = m.works[p.frame];
    if (w.sha256 !== p.sha256) throw new DraftError("Обновите локальный анализ.");
    return { key: "scene-" + p.frame, scene: p.frame, ...(d.contentMode === "scenery" ? {content:"scenery"} : {}), ...values(w.fields, applicableFields(d.contentMode)) };
  });
  const { theme, ...copy } = values(m.fields, releaseFields);
  const themes = themeList(theme);
  const cover = m.works[d.cover!];
  const swatches = (effective(cover.fields.palette) as string[]).map((name) => c.colors[name]);
  return {
    key: d.draftId,
    ...copy,
    theme: themes[0],
    ...(themes.length > 1 ? {themes} : {}),
    publishedAt: d.publishedAt,
    swatches: [...new Set(swatches)],
    cover: "scene-" + d.cover,
    works,
  };
}

export function verifyReview(d: ReleaseDraft, r: Review, base: string) {
  const invalid = () => new DraftError("Ответ сайта не совпадает с выпуском. Обновите подключение.");
  if (
    r.base !== base ||
    !/^[a-f0-9]{64}$/.test(r.reviewId) ||
    !/^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}\/$/.test(r.preview.url) ||
    !r.preview.release.startsWith(r.preview.url + "#/collections/") ||
    !(Date.parse(r.preview.expiresAt) > Date.now()) ||
    r.entry.works.length !== d.picks.length ||
    r.frames.length !== d.picks.length ||
    r.entry.release.cover !== r.entry.works[d.picks.findIndex((p) => p.frame === d.cover)].id ||
    r.assets.length !== 3 * d.picks.length ||
    r.assets.some(
      (a) =>
        !/^\.\/releases\/[a-z0-9-]+\/[a-z0-9-]+\.webp$/.test(a.url) ||
        !/^[a-f0-9]{64}$/.test(a.sha256) ||
        !Number.isSafeInteger(a.bytes) ||
        a.bytes <= 0,
    ) ||
    r.assets.reduce((n, a) => n + a.bytes, 0) !== r.bytes
  )
    throw invalid();
  const m = d.metadata!;
  const expected = projection(d);
  for (const key of [...releaseFields, "themes"])
    if (!isDeepStrictEqual(Reflect.get(r.entry.release, key), Reflect.get(expected,key))) throw invalid();
  if (
    r.entry.release.publishedAt !== d.publishedAt ||
    !isDeepStrictEqual(r.entry.release.swatches, expected.swatches) ||
    new Set(r.assets.map((a) => a.url)).size !== r.assets.length
  )
    throw invalid();
  for (const [i, p] of d.picks.entries()) {
    const item = r.entry.works[i],
      fields = m.works[p.frame].fields,
      frame = r.frames[i];
    // The site derives each work's scalar from the collection. Membership belongs to the release.
    if (Object.hasOwn(item,"themes") || (Object.hasOwn(item,"theme") && Reflect.get(item,"theme") !== expected.theme))
      throw invalid();
    const { width, height } = item.variants.download;
    const meta = m.works[p.frame];
    const size = downloadSize(meta.width, meta.height, m.contract!.catalog.ratios);
    if (width !== size.width || height !== size.height) throw invalid();
    for (const [j, role] of ["thumb", "preview", "download"].entries()) {
      const variant = Reflect.get(item.variants, role);
      const asset = r.assets[i * 3 + j];
      if (!variant || variant.url !== asset.url || variant.bytes !== asset.bytes) throw invalid();
    }
    if (d.contentMode === "scenery") {
      if (item.content !== "scenery" || Object.hasOwn(item,"hair") || Object.hasOwn(item,"characterId")) throw invalid();
    } else if (Object.hasOwn(item,"content")) throw invalid();
    for (const k of applicableFields(d.contentMode)) {
      const value = effective(fields[k]);
      const expectedValue =
        k === "portrait" || k === "landscape"
          ? (value as Point).map((n) => Math.round(n * 100) + "%").join(" ")
          : value;
      if (!isDeepStrictEqual(Reflect.get(item, k), expectedValue)) throw invalid();
    }
    const ratios = m.contract!.catalog.ratios;
    if (frame.id !== item.id || frame.crops.length !== ratios.length) throw invalid();
    frame.crops.forEach((v, j) => {
      const rect = crop(width, height, 9 / ratios[j], effective(fields.portrait) as Point, true);
      if (
        v.ratio !== "9:" + ratios[j] ||
        v.x !== rect.x ||
        v.y !== rect.y ||
        v.width !== rect.width ||
        v.height !== rect.height
      )
        throw new DraftError("Кадрирование сайта изменилось. Обновите NeuroStudio.");
    });
  }
}

export async function main(signal: AbortSignal) {
  try {
    const ref = await runner(signal)(
      "git",
      ["ls-remote", "https://github.com/" + repository + ".git", "refs/heads/main"],
      tmpdir(),
      "github",
    );
    if (/^[a-f0-9]{40}\s/.test(ref)) return ref.slice(0, 40);
  } catch {
    signal.throwIfAborted();
  }
  throw new DraftError("Не удалось проверить main. Проверьте подключение к GitHub.");
}

async function launch(app: string, workspace: string, draft: ReturnType<typeof projection>, signal: AbortSignal) {
  const env: NodeJS.ProcessEnv = {};
  for (const k of ["PATH", "SystemRoot", "TEMP", "TMP", "HOME", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "LANG"])
    env[k] = process.env[k];
  const child = spawn(process.execPath, ["--experimental-strip-types", "scripts/studio.mjs", workspace], {
    cwd: app,
    windowsHide: true,
    env,
    stdio: ["pipe", "pipe", "ignore"],
  });
  const stop = () => {
    child.kill();
  };
  const timer = setTimeout(stop, 240000);
  signal.addEventListener("abort", stop, { once: true });
  try {
    const line = await new Promise<string>((ok, fail) => {
      const lines = createInterface({ input: child.stdout });
      lines.once("line", (s) => {
        lines.close();
        ok(s);
      });
      child.once("error", fail);
      child.once("close", () => fail(new DraftError("CLI сайта остановлен. Повторите проверку.")));
      child.stdin
        .on("error", () => {})
        .end(JSON.stringify({ version: 1, operation: "review", preview: true, draft }));
    });
    const reply = JSON.parse(line);
    if (reply.version !== 1 || reply.ok !== true || !reply.data) {
      const e = reply.error;
      const reason =
        e?.code === "IDENTITY_CONFLICT"
          ? "Адрес выпуска или работы занят либо зарезервирован. Измените название и повторите проверку."
          : e?.code === "DUPLICATE_IMAGE"
            ? "Работа уже есть в каталоге."
            : "Проверьте тексты, дату и параметры работы.";
      throw new DraftError(
        "Сайт отклонил выпуск. " + (Number.isInteger(e?.scene) ? "Сцена " + e.scene + ". " : "") + reason,
      );
    }
    return { review: reply.data as Review, stop, child };
  } catch (e) {
    stop();
    throw e;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
  }
}

type Session = {
  identity?:string;
  review: Review;
  revision: number;
  content: string;
  stop: () => void;
  timer?: NodeJS.Timeout;
  child?: ReturnType<typeof spawn>;
};
export class Reviews {
  protected sessions = new Map<string, Session>();
  private tree?: { root: string; base: string; data: unknown };
  private busy = false;
  constructor(private publishingDir?: string) {}
  stop(id: string) {
    const session = this.sessions.get(id);
    clearTimeout(session?.timer);
    session?.stop();
    this.sessions.delete(id);
  }
  async close() {
    for (const id of this.sessions.keys()) this.stop(id);
    const tree = this.tree;
    this.tree = undefined;
    if (tree) await rm(tree.root, { recursive: true, force: true, maxRetries: 5 });
  }
  async current(d: ReleaseDraft, base: string, signal: AbortSignal) {
    const saved = await savedCapabilities(this.publishingDir);
    if (!saved || saved.sha !== d.metadata?.contract?.sha ||
        (this.tree?.base === base && !isDeepStrictEqual(saved.data,this.tree.data)))
      throw new DraftError("Контракт сайта недоступен или изменился. Обновите подключение.", 422);
    return (await main(signal)) === base;
  }
  // Bind cleanup to the session that existed at request start, never to its replacement.
  cleanup(id: string, revision: number, reviewId: string) {
    const s = this.sessions.get(id);
    return () => {
      if (s && s.revision === revision && s.review.reviewId === reviewId && this.sessions.get(id) === s)
        this.stop(id);
    };
  }
  protected async reachable(review: Review, signal: AbortSignal) {
    // Only the validated, server-owned CLI address may be contacted. Never follow redirects.
    try {
      const response = await fetch(review.preview.url, {
        redirect: "error", cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(2500)])
      });
      await response.body?.cancel();
      return response.ok;
    } catch {
      signal.throwIfAborted();
      return false;
    }
  }
  assertLive(d: ReleaseDraft, review: Review) {
    const s = this.sessions.get(d.draftId);
    if (!s || s.review !== review || s.revision !== d.revision || s.content !== fingerprint(d) ||
        (s.child && (s.child.killed || s.child.exitCode !== null || s.child.signalCode !== null)))
      throw new DraftError("Сеанс предпросмотра завершён. Повторите подготовку.", 410);
    if (!(Date.parse(review.preview.expiresAt) > Date.now()))
      throw new DraftError("Срок предпросмотра истёк. Повторите подготовку.", 410);
  }
  assigned(id:string){return this.sessions.get(id)?.identity}
  assertPending(d:ReleaseDraft,id:string) {
    const review=this.sessions.get(d.draftId)?.review;
    if(!review || review.reviewId!==id)
      throw new DraftError("Проверка устарела. Проверьте выпуск заново.",409);
    this.assertLive(d,review);
    return review;
  }
  async recheck(d: ReleaseDraft, id: string, signal: AbortSignal) {
    const review=this.assertPending(d,id);
    if (!(await this.current(d, review.base, signal)))
      throw new DraftError("Основная ветка сайта изменилась. Повторите подготовку.", 409);
    if (!(await this.reachable(review, signal)))
      throw new DraftError("Локальная страница недоступна. Повторите подготовку.", 410);
    signal.throwIfAborted();
    this.assertLive(d, review);
    return review;
  }
  async confirm(d: ReleaseDraft, id: string, signal: AbortSignal): Promise<NonNullable<ReleaseDraft["approval"]>> {
    const review = await this.recheck(d, id, signal);
    return {
      repository,
      base: review.base,
      reviewId: id,
      content: fingerprint(d),
      revision: d.revision,
      at: new Date().toISOString(),
      rights: true,
      publicOnly: true,
    };
  }
  async prepare(
    d: ReleaseDraft,
    read: (p: DraftPick) => Promise<Buffer>,
    assignment: string | undefined,
    signal: AbortSignal,
    publish?: (tree:string,folder:string,review:Review)=>Promise<void>,
    approvedBase?: string,
  ) {
    const draft = projection(d);
    const saved = await savedCapabilities(this.publishingDir);
    if (!saved || saved.sha !== d.metadata?.contract?.sha)
      throw new DraftError("Проверьте подключение и повторите подготовку.");
    // Keep the check and claim synchronous across concurrent HTTP requests.
    if (this.busy) throw new DraftError("Дождитесь окончания другой проверки.");
    this.busy = true;
    let folder: string | undefined, stop: (() => void) | undefined;
    try {
      const base = await main(signal);
      if (approvedBase && approvedBase !== base)
        throw new MainChanged("Изменилась main. Проверьте выпуск на новой версии сайта.");
      if (this.tree?.base !== base) {
        await this.close();
        const root = await mkdtemp(join(tmpdir(), "ns-site-"));
        try {
          this.tree = { root, base, data: await isolated(root, base, runner(signal)) };
        } catch (e) {
          await rm(root, { force: true, recursive: true, maxRetries: 4 });
          throw e;
        }
      }
      if (!isDeepStrictEqual(this.tree.data, saved.data))
        throw new DraftError("Контракт сайта изменился. Обновите подключение.");
      folder = await mkdtemp(join(tmpdir(), "ns-review-"));
      if (assignment) await writeFile(join(folder, "assignment.json"), assignment, { mode: 0o600 });
      const files = [];
      for (const p of d.picks) {
        signal.throwIfAborted();
        const name = "scene-" + String(p.frame).padStart(2, "0") + ".png",
          path = join(folder, name);
        await writeFile(path, await read(p), { mode: 0o600 });
        files.push({ name, path });
      }
      await pipeline(zipStream(files), createWriteStream(join(folder, "selected.zip"), { mode: 0o600 }), {
        signal,
      });
      signal.throwIfAborted();
      const result = await launch(join(this.tree.root, "checkout", "app"), folder, draft, signal);
      stop = result.stop;
      verifyReview(d, result.review, base);
      const identity = await readFile(join(folder, "assignment.json"), "utf8");
      if ((await main(signal)) !== base) {
        if (publish) throw new MainChanged("Изменилась main. Проверьте выпуск на новой версии сайта.");
        throw new DraftError("Основная ветка сайта изменилась. Повторите проверку.");
      }
      signal.throwIfAborted();
      if(publish){
        stop();
        if(identity!==assignment) throw new DraftError("Изменилось назначение работ.");
        try {await publish(join(this.tree.root,"checkout"),folder,result.review);}
        catch(e){await this.close();throw e;}
        return {review:result.review,identity};
      }
      this.stop(d.draftId);
      const session: Session = { ...result, identity, content: fingerprint(d), revision: d.revision };
      this.sessions.set(d.draftId, session);
      const dispose = () => {
        if (this.sessions.get(d.draftId) === session) this.stop(d.draftId);
      };
      session.timer = setTimeout(dispose, Math.max(0, Date.parse(session.review.preview.expiresAt)-Date.now())).unref();
      result.child.once("close", dispose);
      this.assertLive(d, session.review);
      return { review: result.review, identity };
    } catch (e) {
      stop?.();
      if (publish || e instanceof DraftError) throw e;
      throw new DraftError(
        e instanceof Failure
          ? e.message
          : "Не удалось подготовить выпуск. Проверьте подключение и свободное место.",
      );
    } finally {
      this.busy = false;
      if (folder) await rm(folder, { recursive: true, force: true, maxRetries: 4 });
    }
  }
}
