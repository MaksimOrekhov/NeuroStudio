import type { FastifyInstance } from "fastify";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { desktopSourceCandidate } from "../src/resolution.ts";
import sharp from "sharp";
import { desktopFrame, desktopSource, digest, checkDraft } from "./desktopEdition.ts";
import type { DesktopStore } from "./desktopExport.ts";
import { frameKey, type DesktopChoice } from "../src/desktopEdition.ts";
import type { Catalog } from "../src/releaseMetadata.ts";
import { pixels, preview } from "./releasePixels.ts";
import { localSuggestions } from "./releaseSuggestions.ts";
import { codexVision, validateVision, validateField, type Vision } from "./releaseVision.ts";
import { savedCapabilities } from "./publishing.ts";

type Body = {
  works: DesktopChoice[];
  consent?: boolean;
  expected?: string[];
  field?: string;
  refresh?: boolean;
};
export function desktopMetadata(
  app: FastifyInstance,
  store: DesktopStore,
  batches: string,
  root?: string,
  vision: Vision = codexVision,
) {
  let active = false;
  // Cache only pixel statistics. Always re-check privacy, selected bytes and provenance.
  const cache = new Map<string, Awaited<ReturnType<typeof pixels>>>();
  async function statsFor(bytes: Buffer, sha: string) {
    const hit = cache.get(sha);
    if (hit) return hit;
    const value = await pixels(bytes, sha);
    if (cache.size >= 128) cache.delete(cache.keys().next().value!);
    cache.set(sha, value);
    return value;
  }
  async function resolve(w: DesktopChoice, signal: AbortSignal) {
    const source = await desktopSource(store.dir, batches, w, true);
    const bytes = source.premium?.bytes ?? (await store.load(w.collection, source.file, "qhd", signal)).data;
    return { source, bytes, sha: digest(bytes) };
  }
  async function choices(w: DesktopChoice) {
    const { file, generation } = await desktopFrame(store.dir, batches, w);
    const files = new Set(await readdir(join(store.dir, w.collection)));
    const versions = desktopSourceCandidate(generation) ? ["original"] : [];
    for (const retry of ["", "retry-1", "retry-2"]) {
      const base = file + (retry ? "." + retry + ".png" : "");
      for (const profile of ["gentle", "balanced"]) {
        const prefix = base + (profile === "gentle" ? ".gentle" : "") + ".premium";
        if (files.has(prefix + ".json") && files.has(prefix + ".png"))
          versions.push((retry ? retry + "-" : "") + profile);
      }
    }
    return versions;
  }
  app.get<{ Querystring: Record<string, string> }>("/api/desktop-image", async (req, reply) => {
    reply.header("Cache-Control", "private, no-store");
    try {
      const { collection, frame, manual, version, hash, size } = req.query;
      const { sha, bytes } = await resolve(
        { collection, frame: Number(frame), manual, version, method: "off", title: "", alt: "" },
        new AbortController().signal,
      );
      if (hash === sha)
        return reply.type("image/png").send(
          await sharp(bytes)
            .resize(size === "thumb" ? 480 : size === "fullHd" ? 1920 : 2560)
            .png()
            .toBuffer(),
        );
    } catch {}
    return reply.code(409).send();
  });
  app.post<{ Body: Body }>("/api/desktop-metadata", async (req, reply) => {
    if (req.headers.origin !== "http://" + req.headers.host) return reply.code(403).send();
    reply.header("Cache-Control", "private, no-store");
    const ctrl = new AbortController(),
      signal = ctrl.signal;
    const stop = () => ctrl.abort();
    reply.raw.once("close", stop);
    let acquired = false;
    try {
      const { works, consent, expected, field = "" } = req.body;
      if (consent === true && (works.length > 8 || active))
        return reply.code(409).send({ error: "До 8 работ за один запрос. Дождитесь завершения анализа." });
      checkDraft({
        id: "0".repeat(36),
        revision: 1,
        works,
        cover: frameKey(works[0]),
        title: "",
        description: "",
      });
      const saved = await savedCapabilities(root);
      const catalog = saved?.data as unknown as Catalog | undefined;
      const options: Record<string, string[]> = {};
      for (const w of works) options[frameKey(w)] = await choices(w);
      const items = [];
      const images: Buffer[] = [];
      for (const w of works) {
        signal.throwIfAborted();
        const resolved = await resolve(w, signal).catch(() => null);
        if (!resolved)
          return reply
            .code(409)
            .send({
              options,
              error:
                "Кадр " +
                w.frame +
                " · выберите доступный QHD. Проверьте происхождение Premium и отключите 4K.",
            });
        const { bytes, sha, source: s } = resolved;
        const key = digest(
          JSON.stringify([
            "desktop-analysis-2",
            process.env.CODEX_MODEL,
            frameKey(w),
            s.file,
            s.content,
            s.version,
            sha,
            saved?.sha,
            catalog?.themes,
          ]),
        );
        if (consent === true) {
          if (expected?.[items.length] !== key)
            return reply.code(409).send({ error: "Изображение или словарь изменились. Обновите анализ." });
          images.push(await preview(bytes));
        }
        items.push({
          key,
          sha,
          version: s.version,
          file: s.file,
          approval: s.approval,
          mode: s.content,
          meta: await statsFor(bytes, sha),
        });
      }
      const mode = items.every((i) => i.mode === "scenery") ? "scenery" : "character";
      const local = localSuggestions(
        items.map((i) => i.meta),
        mode,
      );
      const info = items.map(({ meta, ...item }, i) => ({
        ...item,
        ...local.works[i],
        palette: [...meta.dominant, ...meta.accents],
        focus: { x: meta.center[0], y: meta.center[1] },
      }));
      if (consent !== true) return { ...local, options, works: info, available: !!catalog };
      if (
        !catalog ||
        active ||
        images.length > 8 ||
        !["", "title", "alt", "description"].includes(field) ||
        (field === "alt" && images.length !== 1)
      )
        return reply
          .code(409)
          .send({ error: "Для Vision нужен словарь сайта, свободный анализ и до 8 работ за один запрос." });
      acquired = active = true;
      const start = Date.now();
      const { json, tokens } = await vision(images, catalog, signal, {
        field,
        single: field === "alt" || (field === "title" && works.length === 1),
        profile: "desktop",
        contentMode: mode,
      });
      signal.throwIfAborted();
      for (const [i, w] of works.entries())
        if ((await resolve(w, signal)).sha !== items[i].sha) throw Error();
      if ((await savedCapabilities(root))?.sha !== saved?.sha) throw Error();
      const stats = { tokens, elapsed: Date.now() - start };
      if (field) return { ...stats, value: validateField(json, field, catalog) };
      const result = validateVision(json, works.length, catalog, works.length, mode);
      return {
        ...result,
        ...stats,
        cover: result.cover - 1,
        works: result.works.map((v, i) => {
          const [x, y] = v.subject;
          const areas = v.regions?.map((b) => ({
            x: b.left,
            y: b.top,
            width: b.right - b.left,
            height: b.bottom - b.top,
          }));
          return {
            ...info[i],
            title: v.title,
            alt: v.alt,
            tags: v.tags,
            focus: { x, y },
            protectedAreas: areas,
            warning: [
              v.cropRisk || v.uncertain ? "Проверьте фокус" : "",
              x < 0.14 ? "Значки слева" : "",
              y > 0.87 ? "Панель задач или Dock" : "",
              Math.min(x, y, 1 - x, 1 - y) < 0.08 ? "Край кадра" : "",
            ]
              .filter(Boolean)
              .join(" · "),
          };
        }),
      };
    } catch {
      return reply
        .code(409)
        .send({
          error: req.body?.consent
            ? "Vision не завершён. Локальные данные сохранены."
            : "Проверьте выбранные версии. Нужен Native QHD или подтверждённый результат Premium 2×.",
        });
    } finally {
      if (acquired) active = false;
      reply.raw.off("close", stop);
    }
  });
}
