import { isDeepStrictEqual as same } from "node:util";
import { hash, Stop } from "./publicationGuard.ts";
import { assets, catalogPath, requireMatch, serialize, type Catalog } from "./desktopProtocol.ts";
import type { Job } from "./publication.ts";
import { gitBlob, pagesJson, snapshotReader, type ReadSnapshot } from "./publicationSnapshot.ts";

type Api = (signal: AbortSignal, path: string, filter: string) => Promise<any>;
type Check = { name: string; head_sha: string; conclusion: string; steps: string[] };
const browsers = ["static", "chromium", "firefox", "webkit", "visual"];
export function verifiedJobs(
  checks: Check[],
  sha: string,
  backend: boolean,
  push: boolean,
  integration: boolean,
) {
  const passed = (name: string, ...steps: string[]) =>
    checks.some(
      (c) =>
        c.name === name &&
        c.head_sha === sha &&
        c.conclusion === "success" &&
        steps.every((step) => c.steps.includes(step)),
    );
  if (backend)
    return (
      passed("backend", "Validate backend import and production projection") &&
      (!integration ||
        ["postgres-regression", "postgres-browser", "component-gate"].every((name) => passed(name)))
    );
  const full = browsers.every((name) => passed(name));
  const fast =
    !integration &&
    browsers.every((name) => checks.some((c) => c.name === name && c.conclusion === "skipped")) &&
    passed(
      "verify",
      "Verify catalog, static pages, Preview and downloads in Chromium",
      "Confirm base or await the exact backend contract",
    );
  return (
    (full || fast) &&
    passed("route", "Build once for browser tests and Pages") &&
    passed(
      "verify",
      "Check release-only changes against the merge base",
      "Match the build checked by the browsers",
    ) &&
    (!push ||
      (passed("deploy", "Deploy verified artifact") &&
        passed("readback", "Verify the deployed revision, routes and download bytes")))
  );
}

export async function desktopActions(api: Api, j: Job, s: AbortSignal, main?: string, head = j.proof!.sha) {
  const sha = main ?? head;
  let deployment = 0;
  for (const name of ["quality", "backend"]) {
    const event = main ? "push" : "pull_request";
    const runs = await api(
      s,
      "/actions/workflows/" +
        name +
        ".yml/runs?event=" +
        event +
        "&head_sha=" +
        sha +
        (main ? "&branch=main" : ""),
      ".workflow_runs | map({id,event,head_sha,head_branch,status,conclusion,prs:[.pull_requests[]|{number,base:.base.sha}]})",
    );
    const run = runs[0];
    if (!run || run.status !== "completed") return;
    if (run.conclusion !== "success") throw new Stop("Проверка " + name + " не прошла. Проверьте Actions.");
    requireMatch(
      run.event === event &&
        run.head_sha === sha &&
        Number.isSafeInteger(run.id) &&
        run.head_branch === (main ? "main" : j.branch) &&
        // After branch deletion GitHub returns an empty association even for successful PR runs.
        // Merged reads have already verified PR number, repository, branch, head, base and merge.
        (main ||
          (j.merged && run.prs.length === 0) ||
          run.prs.some((p: any) => p.number === j.pr && p.base === j.approval.base)),
      "Проверьте HEAD, базу PR и соответствие запуска Actions.",
    );
    const checks = await api(
      s,
      "/actions/runs/" + run.id + "/jobs?per_page=100",
      '.jobs | map({name,head_sha,conclusion,steps:[.steps[]?|select(.conclusion=="success")|.name]})',
    );
    if (!verifiedJobs(checks, sha, name === "backend", !!main, !main || main === j.merged)) return;
    if (name === "quality") deployment = run.id;
  }
  return deployment;
}

export async function desktopLive(
  api: Api,
  get: (path: string, s: AbortSignal) => Promise<Response>,
  site: string,
  j: Job,
  s: AbortSignal,
  head = j.proof!.sha,
  read: ReadSnapshot = snapshotReader(),
) {
  const current = () => api(s, "/branches/main", ".commit.sha");
  const main: string = await current();
  const merge = j.merged!;
  const { result } = j.desktop!;
  const { entry } = result;
  requireMatch(
    /^[a-f0-9]{40}$/.test(main) &&
      /^[a-f0-9]{40}$/.test(merge) &&
      (merge === main || (await api(s, "/compare/" + merge + "..." + main, ".status")) === "ahead"),
    "Слияние не подтверждено в main.",
  );
  const waiting = { main, revision: main, message: "Ожидаем обязательные проверки Desktop и Pages" };
  if (!(await desktopActions(api, j, s, undefined, head))) return waiting;
  const deployment = await desktopActions(api, j, s, main);
  if (!deployment) return waiting;
  const info = { main, revision: main, deployment };
  const retry = { ...info, message: "Ожидаем актуальный Desktop на Pages" };
  const files = assets(entry);
  const paths = files.map((f) => {
    requireMatch(f.path === "media/" + f.sha256 + ".png" && /^[a-f0-9]{64}$/.test(f.sha256));
    return "app/desktop/" + f.path;
  });
  let snapshot: Catalog | undefined;
  let media: Map<string, string> | undefined;
  for (const rev of new Set([merge, main])) {
    const { text: data, blobs } = await read(s, rev, "app/" + catalogPath, paths);
    s.throwIfAborted();
    requireMatch(
      paths.every((p) => blobs.has(p) && (!media || blobs.get(p) === media.get(p))),
      "Состав PNG в Git изменился.",
    );
    media = blobs;
    const catalog: Catalog = JSON.parse(data);
    requireMatch(
      catalog.schemaVersion === 1 &&
        serialize(catalog) === data &&
        typeof catalog.revision === "string" &&
        /^[1-9]\d{0,18}$/.test(catalog.revision) &&
        BigInt(catalog.revision) <= 9223372036854775807n &&
        (catalog.revision === result.revision
          ? hash(data) === result.catalogSha256
          : rev !== merge && BigInt(catalog.revision) > BigInt(result.revision)) &&
        same(
          catalog.editions.filter((e) => e.release.id === entry.release.id),
          [entry],
        ),
      "Запись Desktop в Git отличается от подтверждённой.",
    );
    snapshot = catalog;
  }
  const marker = async () => (await pagesJson(await get("revision.json?check=" + main, s), s)).revision;
  if ((await marker()) !== main) return retry;
  const routes = ["#/desktop", ...entry.works.map((w) => "#/desktop?view=" + w.slug)];
  // Hash navigation runs in the browser. Actions readback verifies routing; here verify its exact shell and data.
  for (const path of routes) {
    const html = await (await get(path, s)).text();
    if (
      !html.includes('id="app"') ||
      !html.includes('name="ndv-revision" content="' + main + '"') ||
      !html.includes('name="ndv-desktop" content="available"')
    )
      return retry;
  }
  if (!same(await pagesJson(await get(catalogPath, s), s), snapshot)) return retry;
  for (const f of files) {
    const bytes = Buffer.from(await (await get("desktop/" + f.path, s)).arrayBuffer());
    if (
      bytes.length !== f.bytes ||
      hash(bytes) !== f.sha256 ||
      media?.get("app/desktop/" + f.path) !== gitBlob(bytes)
    )
      return { ...info, message: "Проверяем длины и SHA-256 изображений Desktop" };
  }
  if ((await marker()) !== main || (await current()) !== main)
    return { ...info, message: "Проверяем новую версию main" };
  s.throwIfAborted();
  return {
    ...info,
    message: "Desktop проверен на Pages. PostgreSQL проверяется отдельно.",
    links: routes.map((r) => site + r),
  };
}
