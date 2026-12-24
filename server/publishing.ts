import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile, unlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import type { FastifyInstance } from "fastify";

const repository = "MaksimOrekhov/neuro-dreams-verse";
const remote = "https://github.com/" + repository;
const errors = {
  path: "Папка не найдена. Укажите существующий checkout через NDV_CHECKOUT и перезапустите сервер.",
  git: "Не найден Git или корень клона. Установите Git и выберите полный клон сайта.",
  origin: "Неверный origin. Выберите клон MaksimOrekhov/neuro-dreams-verse.",
  main: "Нет актуальной origin/main. Выполните git fetch origin main в папке сайта.",
  node: "Нужна Node.js 22.22+. Обновите Node и перезапустите NeuroStudio.",
  deps: "Не готовы зависимости. Выполните npm ci в app и проверьте доступ к npm.",
  cli: "Studio CLI отсутствует или устарел. Обновите клон сайта до актуальной main.",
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

export function capabilities(raw: string) {
  let reply;
  try { reply = JSON.parse(raw); } catch { throw new Failure("cli"); }
  if (reply?.version !== 1 || reply.error?.code === "UNSUPPORTED_VERSION") throw new Failure("protocol");
  const data = reply.data;
  if (reply.ok !== true || !data || !["themes","lighting","hair","roles","operations","ratios"].every(
    key => Array.isArray(data[key]) && data[key].length) ||
    !data.operations.includes("capabilities") || !data.colors || !data.limits || !data.format)
    throw new Failure("cli");
  const keys = ["themes","colors","lighting","hair","limits","ratios","format","maxSceneBytes",
    "focus","text","slug","asset","roles","operations","withdraw"];
  return Object.fromEntries(keys.map(key => [key, data[key]]));
}

type Run = (file: string, args: string[], cwd: string, code: Code, input?: string) => Promise<string>;
function runner(signal: AbortSignal): Run {
  return (file, args, cwd, code, input) => new Promise((accept, reject) => {
    if (signal.aborted) return reject(new Failure("cancelled"));
    // Never pass the server's credentials to the site process.
    const env: NodeJS.ProcessEnv = { GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1" };
    for (const key of ["PATH","SystemRoot","TEMP","TMP","HOME","USERPROFILE","LOCALAPPDATA","APPDATA","LANG",
      ...(file === "gh" ? ["GH_CONFIG_DIR","GH_TOKEN","GITHUB_TOKEN"] : [])]) env[key] = process.env[key];
    const child = execFile(file, args, { cwd, env, shell: false, windowsHide: true,
      timeout: 90000, maxBuffer: 256 * 1024, encoding: "utf8", killSignal: "SIGKILL" }, (err, stdout, stderr) => {
      signal.removeEventListener("abort", cancel);
      if (signal.aborted) return reject(new Failure("cancelled"));
      if (err?.killed) return reject(new Failure("timeout"));
      if (err && !(input && err.code === 1 && stdout)) {
        if (file === "gh" && /HTTP 401|gh auth login|not logged/i.test(stderr)) code = "auth";
        if (file === "gh" && /HTTP 403/.test(stderr)) code = "rights";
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
async function isolated(root: string, sha: string, run: Run) {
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
  const result = await run(process.execPath, ["--experimental-strip-types","scripts/studio.mjs",workspace],
    app, "cli", JSON.stringify({ version: 1, operation: "capabilities" }));
  return capabilities(result);
}

export async function inspect(path: string, root: string, run: Run, version = process.versions.node) {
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
  if (!existsSync(join(app,"scripts/studio.mjs"))) throw new Failure("cli");
  for (const name of ["sharp","prettier","yauzl"])
    if (!existsSync(join(app,"node_modules",name,"package.json"))) throw new Failure("deps");
  const local = await git("rev-parse","--verify","refs/remotes/origin/main^{commit}").catch(() => "");
  if (!local) throw new Failure("main");
  // Compare source as text (Git for Windows may convert LF to CRLF). Never execute local edits.
  const cli = "app/scripts/studio.mjs";
  const expected = await git("show",local + ":" + cli).catch(() => "");
  const installed = await readFile(join(path,cli),"utf8").catch(() => "");
  if (!expected || installed.trim().replaceAll("\r\n","\n") !== expected.replaceAll("\r\n","\n"))
    throw new Failure("cli");
  await run("gh",["--version"],root,"auth");
  const api = (suffix: string, query: string) => run("gh",["api","--hostname","github.com","repos/"+repository+suffix,"--jq",query],root,"github");
  if (await api("",".permissions.push") !== "true") throw new Failure("rights");
  const sha = await api("/branches/main",".commit.sha");
  if (!/^[a-f0-9]{40}$/.test(sha) || local !== sha) throw new Failure("main");
  return { sha, data: await isolated(root,sha,run) };
}

const failure = (err: unknown) => {
  const code = err instanceof Failure ? err.code : "workspace";
  return { code, message: errors[code] };
};

export function publishing(app: FastifyInstance, root = join(homedir(),".neurostudio","publishing"),
  paths = [process.env.NDV_CHECKOUT, ...["NeuroDreamsVerse","neuro-dreams-verse"].map(name => resolve(import.meta.dirname,"../..",name))]
    .filter((p): p is string => !!p).map(p => resolve(p)), check = inspect) {
  const file = join(root,"settings.json");
  const settings = async () => {
    const saved = await readFile(file,"utf8").then(JSON.parse).catch(() => null);
    const path = paths.includes(saved?.path) ? saved.path : paths.find(p => existsSync(join(p,".git"))) ?? paths[0];
    return { repository, branch:"main", paths, path, last: path === saved?.path ? saved.last : null };
  };
  app.get("/api/publishing", async (req,reply) => {
    if (req.headers.origin && req.headers.origin !== "http://" + req.headers.host) return reply.code(403).send();
    return settings();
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
      await writeFile(file+".tmp",JSON.stringify({ path:body.path,last }), { mode:0o600 });
      await rename(file+".tmp",file);
      return settings();
    } catch (e) { return reply.code(409).send(failure(e)); }
    finally { lock?.close(); }
  });
}
