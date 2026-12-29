import { desktopDraftRoutes } from "./desktopDrafts.ts";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { Readable } from "node:stream";
import yazl from "yazl";
import { DesktopError, DesktopStore } from "./desktopExport.ts";
import type { Format } from "../src/desktopExport.ts";

function problem(reply: FastifyReply, e: unknown) {
  const full = (e as NodeJS.ErrnoException)?.code === "ENOSPC";
  const error = full ? "Недостаточно места на диске." :
    e instanceof DesktopError ? e.message : "Не удалось прочитать или записать файл.";
  return reply.code(409).send({ error });
}

export function desktopRoutes(app: FastifyInstance, store: DesktopStore, active: () => boolean,
  bridge?: { bridge?:import("./desktopBridge.ts").DesktopBridge; publisher?:ReturnType<typeof import("./drafts.ts").draftRoutes>; batches:string; main?:(signal:AbortSignal)=>Promise<string> }) {
  let job: AbortController | undefined;
  const starting = new Set<object>();
  const gpu = (url: string) => ["/api/autopilot/start", "/api/collections/:id/frames/:frame/regenerate",
    "/api/collections/:id/frames/:frame/repair"].includes(url);
  app.addHook("preHandler", async (req, reply) => {
    if (!gpu(req.routeOptions.url ?? "")) return;
    if (job) return reply.code(409).send({ error: "Сначала завершите экспорт Desktop." });
    starting.add(req);
  });
  app.addHook("onResponse", async req => { starting.delete(req); });
  app.addHook("preClose", async () => { job?.abort(); });

  async function exclusive(reply:FastifyReply,operation:(signal:AbortSignal)=>Promise<unknown>) {
    if (active() || starting.size || job) return reply.code(409).send({ error: "Идёт обработка. Повторите после завершения." });
    const ctrl = job = new AbortController();
    const cancel = () => ctrl.abort();
    reply.raw.once("close", cancel);
    try { return await operation(ctrl.signal); }
    finally {
      reply.raw.off("close", cancel);
      job = undefined;
    }
  }
  if (bridge) desktopDraftRoutes(app,store,bridge.batches,exclusive,bridge.main,undefined,bridge.bridge,bridge.publisher);

  const base = "/api/collections/:id/desktop";
  app.post<{ Params: {id:string}; Body: {file:string; kind:Format} }>(base, async (req, reply) => {
    try {
      return await exclusive(reply,async signal=>{
        const {file,kind}=req.body;
        return (await store.load(req.params.id,file,kind,signal)).result;
      });
    } catch(e) { return problem(reply,e); }
  });

  // Downloads only read previously prepared bytes. Never run inference on GET.
  app.get<{Params:{id:string}; Querystring:{refs:string; zip?:string}}>(base, async (req, reply) => {
    try {
      const {refs, zip} = req.query;
      const items = refs.split(",");
      if (items.length > 12 || new Set(items).size !== items.length || (!zip && items.length !== 1))
        throw new DesktopError("Некорректный выбор файлов.");
      const archive = new yazl.ZipFile();
      const names = new Set<string>();
      reply.header("Cache-Control", "private, no-store");
      for (const ref of items) {
        const [file, kind, sha] = ref.split(":");
        if (!sha || ref !== [file, kind, sha].join(":")) throw new DesktopError("Неверная ссылка.");
        const { data, result } = await store.load(req.params.id, file, kind as Format, new AbortController().signal, sha);
        const name = result.media.path;
        if (!zip) return reply.type("image/png").header("Content-Disposition", 'attachment; filename="'+name+'"').send(data);
        if (names.has(name)) throw new DesktopError("Повтор файла.");
        names.add(name);
        archive.addBuffer(data, name, { compress: false });
      }
      archive.end();
      return reply.type("application/zip").header("Content-Disposition", 'attachment; filename="desktop.zip"')
        .send(archive.outputStream as unknown as Readable);
    } catch (e) { return problem(reply, e); }
  });
}
