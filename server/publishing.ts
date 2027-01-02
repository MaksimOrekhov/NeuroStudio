import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile, unlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import type { FastifyInstance } from "fastify";

import { checkDesktop, request, response } from "./desktopProtocol.ts";
import { Changed } from "./publicationGuard.ts";
import { repository } from "../src/publication.ts";
export { repository };
const remote = "https://github.com/" + repository;
const errors = {
  limit:"Лимит GitHub исчерпан. Повторите позже.",
  path: "Папка не найдена. Укажите существующий checkout через NDV_CHECKOUT и перезапустите сервер.",
  git: "Не найден Git или корень клона. Установите Git и выберите полный клон сайта.",
  origin: "Неверный origin. Выберите клон MaksimOrekhov/neuro-dreams-verse.",
  main: "main изменилась во время проверки. Повторите обновление подключения.",
  node: "Нужна Node.js 22.22+. Обновите Node и перезапустите NeuroStudio.",
  deps: "Не удалось выполнить npm ci в отдельной рабочей папке. Проверьте доступ к npm, lock-файл сайта и свободное место, затем повторите проверку.",
  cli: "Studio CLI отсутствует или вернул несовместимые capabilities v1. Обновите клон сайта до актуальной main и повторите проверку.",
  protocol: "Нужен Studio protocol v1. Проверьте совместимость версий сайта и NeuroStudio.",
  auth: "Нет авторизации GitHub. Установите gh и выполните gh auth login для github.com.",
  github: "GitHub недоступен. Проверьте сеть, доступ к репозиторию и повторите проверку.",
  rights: "Нет прав на отправку изменений. Проверьте аккаунт gh и права записи в репозиторий.",
  workspace: "Не удалось подготовить рабочую папку. Проверьте права записи и свободное место в домашней папке.",
  busy: "Уже идёт проверка. Дождитесь завершения и повторите попытку.",
  timeout: "Время ожидания истекло. Проверьте сеть и повторите проверку.",
  cancelled: "Проверка отменена. Запустите её повторно.",
};
type Code = keyof typeof errors;
export class Failure extends Error {
  constructor(readonly code: Code) { super(errors[code]); }
}

const requiredOperations = ["capabilities","status","prepare","review","validate","activate"];
const requiredRoles = ["thumb","preview","download"];
const limitKeys = ["master","download","output","edge"];
const record = (value: unknown): value is Record<string,unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const label = (value: unknown) => typeof value === "string" && value.trim().length > 0 && value === value.trim();
const positiveInt = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value > 0;
const catalog = (value: unknown, required: string[] = []) =>
  Array.isArray(value) && value.length > 0 && value.every(label) &&
  new Set(value).size === value.length && required.every(item => value.includes(item));

function validateData(data: unknown) {
  if (!record(data)) throw new Failure("cli");
  const { colors, limits, ratios } = data;
  if (!catalog(data.operations,requiredOperations) || !catalog(data.roles,requiredRoles) ||
      !catalog(data.themes) || !catalog(data.lighting) || !catalog(data.hair) ||
      !record(colors) || !Object.keys(colors).length || !Object.entries(colors).every(([name,hex]) =>
        label(name) && typeof hex === "string" && /^#[0-9a-f]{6}$/i.test(hex)) ||
      !record(limits) || !limitKeys.every(key => positiveInt(limits[key])) || !positiveInt(data.maxSceneBytes) ||
      !Array.isArray(ratios) || !ratios.length || !ratios.every(n => Number.isFinite(n) && n > 0) ||
      new Set(ratios).size !== ratios.length || data.format !== "NS-007" ||
      ![data.focus,data.text,data.slug,data.asset].every(label) || typeof data.withdraw !== "boolean")
    throw new Failure("cli");

  const keys = ["themes","colors","lighting","hair","limits","ratios","format","maxSceneBytes",
    "focus","text","slug","asset","roles","operations","withdraw"];
  const descriptions = data.themeDescriptions, rules = data.collectionThemes;
  const themes = data.themes as string[];
  if (descriptions !== undefined) {
    if (!record(descriptions) || !themes.every(k => Object.hasOwn(descriptions,k) && label(descriptions[k])))
      throw new Failure("cli");
    keys.push("themeDescriptions");
  }
  if (rules !== undefined) {
    if (!record(rules) || rules.field !== "themes" || rules.primary !== "theme" ||
        typeof rules.primaryFirst !== "boolean" || rules.unique !== true ||
        !record(rules.legacy) || !Object.entries(rules.legacy).every(([old,key]) =>
          label(old) && !themes.includes(old) && typeof key === "string" && themes.includes(key)))
      throw new Failure("cli");
    keys.push("collectionThemes");
  }
  if (record(data.mobileScenery) && data.mobileScenery.capability === "mobile.scenery.v1")
    keys.push("mobileScenery");
  if (data.tags !== undefined) {
    if (!catalog(data.tags)) throw new Failure("cli");
    keys.push("tags");
  }
  return Object.fromEntries(keys.map(key => [key, data[key]]));
}

export function capabilities(raw: string) {
  let reply;
  try { reply = JSON.parse(raw); } catch { throw new Failure("cli"); }
  if (reply?.version !== 1 || reply.error?.code === "UNSUPPORTED_VERSION") throw new Failure("protocol");
  if (reply.ok !== true || reply.error != null) throw new Failure("cli");
  return validateData(reply.data);
}

// Never pass the server's credentials to the site process.
export function commandEnv(file:string) {
  const env: NodeJS.ProcessEnv = { GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1" };
  for (const key of ["PATH","SystemRoot","TEMP","TMP","HOME","USERPROFILE","LOCALAPPDATA","APPDATA","LANG",
    ...(file === "gh" ? ["GH_CONFIG_DIR","GH_TOKEN","GITHUB_TOKEN"] : [])]) env[key] = process.env[key];
  return env;
}

type Run = (file: string, args: string[], cwd: string, code: Code, input?: string) => Promise<string>;
export function runner(signal: AbortSignal): Run {
  return (file, args, cwd, code, input) => new Promise((accept, reject) => {
    if (signal.aborted) return reject(new Failure("cancelled"));
    const env = commandEnv(file);
    const child = execFile(file, args, { cwd, env, shell: false, windowsHide: true,
      timeout: 90000, maxBuffer: 256 * 1024, encoding: "utf8", killSignal: "SIGKILL" }, (err, stdout, stderr) => {
      signal.removeEventListener("abort", cancel);
      if (signal.aborted) return reject(new Failure("cancelled"));
      if (err?.killed) return reject(new Failure("timeout"));
      if (err) {
        // A handled v1 error can explain exit 1, but a failed process cannot report success.
        if (file===process.execPath && input && err.code === 1 && stdout) {
          try { capabilities(stdout); } catch (e) { return reject(e); }
        }
        if (file === "gh" && /HTTP 401|gh auth login|not logged/i.test(stderr)) code = "auth";
        if (file === "gh" && /HTTP 403/.test(stderr)) code = "rights";
        if(file==="gh" && /rate limit|HTTP 429/i.test(stderr)) code="limit";
        reject(new Failure(code));
      } else accept(stdout.trim());
    });
    const cancel = () => child.kill("SIGKILL");
    signal.addEventListener("abort", cancel, { once: true });
    child.stdin?.on("error", () => {}).end(input);
  });
}

async function directory(path: string) {
  return (await lstat(path).catch(() => null))?.isDirectory();
}

// The private bare cache owns the detached tree. Never write into the selected clone.
export async function checkout(root: string, sha: string, run: Run) {
  const bare = join(root, "mirror.git");
  const tree = join(root, "checkout");
  const git = (...args: string[]) => run("git", ["--git-dir", bare, ...args], root, "workspace");
  if (!await directory(bare)) await mkdir(bare, { mode: 0o700 });
  await run("git", ["init","--bare",bare], root, "workspace");
  await git("worktree","prune","--expire","now");
  await run("git", ["--git-dir", bare, "fetch","--no-tags",remote + ".git","refs/heads/main:refs/cache/main"], root, "github");
  if (await git("rev-parse","FETCH_HEAD") !== sha) throw new Failure("main");
  await git("worktree","add","--detach",tree,sha);
  const app = join(tree, "app");
  const npm = process.env.npm_execpath ?? join(dirname(process.execPath),
    process.platform === "win32" ? "node_modules" : "../lib/node_modules","npm/bin/npm-cli.js");
  await run(process.execPath, [npm,"ci","--ignore-scripts","--no-audit","--no-fund","--prefer-offline","--include=dev"], app,"deps");
  const workspace = join(root, "private");
  await mkdir(workspace, { mode: 0o700 });
  return {app,workspace};
}
async function mobile(app:string,workspace:string,run:Run) {
  const result = await run(process.execPath, ["--experimental-strip-types","scripts/studio.mjs",workspace],
    app, "cli", JSON.stringify({ version: 1, operation: "capabilities" }));
  return capabilities(result);
}

export async function isolated(root:string,sha:string,run:Run) {
  const {app,workspace}=await checkout(root,sha,run);
  return mobile(app,workspace,run);
}
export async function inspect(path: string, root: string, run: Run, version = process.versions.node, refresh=false) {
  if (!await directory(path)) throw new Failure("path");
  if (!await directory(join(path, ".git"))) throw new Failure("git");
  const git = (...args: string[]) => run("git", ["-C",path,...args], root, "git");
  if (await git("rev-parse","--is-inside-work-tree") !== "true" ||
      await git("rev-parse","--is-shallow-repository") !== "false") throw new Failure("git");
  const origin = await git("config","--local","--get-all","remote.origin.url").catch(() => "");
  if (![remote, "git@github.com:" + repository, "ssh://git@github.com/" + repository]
      .some(url => [url,url+".git"].includes(origin))) throw new Failure("origin");
  const [major, minor] = version.split(".").map(Number);
  if (major < 22 || major === 22 && minor < 22) throw new Failure("node");
  const app = join(path,"app");
  if (!refresh && !existsSync(join(app,"scripts/studio.mjs"))) throw new Failure("cli");
  const local = await git("rev-parse","--verify","refs/remotes/origin/main^{commit}").catch(() => "");
  if (!refresh && !local) throw new Failure("main");
  // Compare source as text (Git for Windows may convert LF to CRLF). Never execute local edits.
  const cli = "app/scripts/studio.mjs";
  const expected = refresh ? "" : await git("show",local + ":" + cli).catch(() => "");
  const installed = refresh ? "" : await readFile(join(path,cli),"utf8").catch(() => "");
  if (!refresh && (!expected || installed.trim().replaceAll("\r\n","\n") !== expected.replaceAll("\r\n","\n")))
    throw new Failure("cli");
  await run("gh",["--version"],root,"auth");
  const api = (suffix: string, query: string) => run("gh",["api","--hostname","github.com","repos/"+repository+suffix,"--jq",query],root,"github");
  if (await api("",".permissions.push") !== "true") throw new Failure("rights");
  const sha = await api("/branches/main",".commit.sha");
  if (!/^[a-f0-9]{40}$/.test(sha) || (!refresh && local !== sha)) throw new Failure("main");
  const tree=await checkout(root,sha,run);
  if(!refresh) return {sha,data:await mobile(tree.app,tree.workspace,run)};
  const legacy=await mobile(tree.app,tree.workspace,run).then(data=>({data})).catch(failure);
  const desktop=await run(process.execPath,["--experimental-strip-types","scripts/studio.mjs",tree.workspace],
    tree.app,"cli",request("capabilities")).then(raw=>({data:checkDesktop(response(raw))}))
    .catch(e=>({message:e instanceof Changed ? e.message : "Desktop v1 недоступен. Проверьте поддержку NDV-057."}));
  if(await api("/branches/main",".commit.sha")!==sha) throw new Failure("main");
  return {sha,localCurrent:local===sha,...legacy,desktop};
}

const failure = (err: unknown) => {
  const code = err instanceof Failure ? err.code : "workspace";
  return { code, message: errors[code] };
};

const publishingRoot = join(homedir(),".neurostudio","publishing");

export async function savedCapabilities(root = publishingRoot) {
  try {
    const saved = JSON.parse(await readFile(join(root,"settings.json"),"utf8"));
    const entry = saved.last?.data ? saved.last : saved.compatible;
    return { sha:entry.sha, data:validateData(entry.data) };
  } catch { return null; }
}

export function publishing(app: FastifyInstance, root = publishingRoot,
  paths = [process.env.NDV_CHECKOUT, ...["NeuroDreamsVerse","neuro-dreams-verse"].map(name => resolve(import.meta.dirname,"../..",name))]
    .filter((p): p is string => !!p).map(p => resolve(p)), check:typeof inspect = (path,root,run)=>inspect(path,root,run,process.versions.node,true),
  current?: (signal:AbortSignal)=>Promise<string>) {
  const file = join(root,"settings.json");
  const settings = async () => {
    const saved = await readFile(file,"utf8").then(JSON.parse).catch(() => null);
    const path = paths.includes(saved?.path) ? saved.path : paths.find(p => existsSync(join(p,".git"))) ?? paths[0];
    let last = path === saved?.path ? saved.last : null;
    // Older versions could persist a successful check with incomplete capabilities.
    if (last && !last.code) {
      try { last.data = validateData(last.data); }
      catch (e) { last = { at:last.at, node:last.node, ...failure(e) }; }
    }
    return { repository, branch:"main", paths, path, last };
  };
  app.get("/api/publishing", async (req,reply) => {
    if (req.headers.origin && req.headers.origin !== "http://" + req.headers.host) return reply.code(403).send();
    const saved=await settings();
    if((req.query as {fresh?:string}).fresh==="1" && saved.last?.sha){
      const signal=AbortSignal.timeout(10000);
      const sha=await (current ? current(signal) :
        runner(signal)("gh",["api","--hostname","github.com","repos/"+repository+"/branches/main","--jq",".commit.sha"],root,"github")
      ).catch(()=>null);
      return {...saved,currentSha:sha};
    }
    return saved;
  });
  app.post("/api/publishing/check", async (req,reply) => {
    if (req.headers.origin !== "http://" + req.headers.host) return reply.code(403).send();
    const body = req.body as { path?: string };
    if (!body?.path || !paths.includes(body.path) || Object.keys(body).length !== 1) return reply.code(400).send();
    const controller = new AbortController();
    reply.raw.on("close", () => controller.abort());
    let lock;
    try {
      await mkdir(root, { recursive:true, mode:0o700 });
      if (!await directory(root) || resolve(await realpath(root)) !== resolve(root)) throw new Failure("workspace");
      // SQLite releases the exclusive lock even if Studio crashes.
      const { DatabaseSync } = await import("node:sqlite");
      lock = new DatabaseSync(join(root,"lock.sqlite"));
      try { lock.exec("BEGIN EXCLUSIVE"); } catch { throw new Failure("busy"); }
      const marker = join(root,"active");
      const clean = async () => {
        if (!existsSync(marker)) return;
        if (await readFile(marker,"utf8") !== "v1") throw new Failure("workspace");
        for (const name of ["checkout","private"]) {
          await rm(join(root,name), { recursive:true, force:true, maxRetries:3 });
        }
        const bare = join(root,"mirror.git");
        if (await directory(bare) && existsSync(join(bare,"HEAD"))) {
          await runner(new AbortController().signal)("git",["--git-dir",bare,"worktree","prune","--expire","now"],root,"workspace");
        }
        await unlink(marker);
      };
      await clean();
      for (const name of ["checkout","private"]) {
        if (await lstat(join(root,name)).catch(() => null)) throw new Failure("workspace");
      }
      await writeFile(marker,"v1", { flag:"wx", mode:0o600 });
      let result;
      try {
        result = await check(body.path,root,runner(controller.signal));
      } catch (e) { result = failure(e); }
      finally { await clean(); }
      const last = { ...result, at: new Date().toISOString(), node: process.versions.node };
      const compatible = "data" in result ? undefined : await savedCapabilities(root);
      await writeFile(file+".tmp",JSON.stringify({ path:body.path,last,compatible }), { mode:0o600 });
      await rename(file+".tmp",file);
      return settings();
    } catch (e) { return reply.code(409).send(failure(e)); }
    finally { lock?.close(); }
  });
}
