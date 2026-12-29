import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import type { DesktopAssignment, DesktopEdition } from "../src/desktopEdition.ts";
import {
  catalogPath,
  checkDesktop,
  discovery,
  request,
  response,
  serialize,
  verifyAssignment,
} from "../server/desktopProtocol.ts";
import { gitBlob, previewValid, type DesktopReceipt } from "../server/desktopBridge.ts";
import { desktopLive, verifiedJobs } from "../server/desktopLive.ts";
import {
  hash,
  initQueue,
  enqueue,
  enqueueDesktop,
  Queue,
  jobs,
  save,
  type Job,
} from "../server/publication.ts";
import { GitHub } from "../server/releaseRemote.ts";
import { repository } from "../server/publishing.ts";
const base = "1".repeat(40),
  head = "2".repeat(40),
  merge = "3".repeat(40);
const protocol = { orientation: "desktop", desktopVersion: 1 } as const;
const bytes = Buffer.from("existing PNG fixture");
const file = {
  method: "original",
  format: "png",
  width: 2560,
  height: 1440,
  sha256: hash(bytes),
  bytes: bytes.length,
  path: "media/" + hash(bytes) + ".png",
} as const;
const slug = "desktop-" + "a".repeat(20);
const entry: DesktopEdition = {
  orientation: "desktop",
  version: 1,
  release: { id: slug, slug, title: "Summit", members: [2], cover: 2 },
  works: [
    {
      id: 2,
      orientation: "desktop",
      slug,
      content: "scenery",
      title: "Peak",
      alt: "Snow",
      thumb: file,
      preview: file,
      downloads: { qhd: file, fullHd: file },
    },
  ],
};
const catalog = { schemaVersion: 1, revision: "1", editions: [entry] };
const manifest = serialize(entry),
  catalogSha256 = hash(serialize(catalog));
const result: DesktopAssignment = {
  ...protocol,
  entry,
  revision: "1",
  base,
  catalogSha256,
  paths: [catalogPath, "desktop/" + file.path],
  reviewId: hash(JSON.stringify([1, protocol, base, hash(manifest), catalogSha256, entry])),
};
const receipt: DesktopReceipt = {
  manifest,
  sources: [],
  result,
  draft: { id: "a", revision: 1, title: "Snow", description: "", cover: "", works: [] },
};
const s = new AbortController().signal;
test("NS-071 desktop uses the closed discovery envelope and rejects downgrade independently", () => {
  assert.deepEqual(JSON.parse(request("capabilities")), {
    version: 1,
    ...protocol,
    operation: "capabilities",
  });
  assert.deepEqual(
    checkDesktop(response(JSON.stringify({ version: 1, ok: true, data: discovery }))),
    discovery,
  );
  for (const key of Object.keys(discovery)) assert.throws(() => checkDesktop({ ...discovery, [key]: null }));
  for (const code of [
    "STALE_REVIEW",
    "STALE_BASE",
    "BUSY",
    "UNSAFE_METADATA",
    "INVALID_MEDIA",
    "MISSING_FILE",
    "UNSUPPORTED_VERSION",
    "HASH_MISMATCH",
    "UNSAFE_PNG",
    "UNRELATED_DERIVATIVE",
    "INVALID_CATALOG",
    "UNEXPECTED_FILE",
    "IDENTITY_CONFLICT",
    "OTHER",
  ])
    assert.throws(() => response(JSON.stringify({ version: 1, ok: false, error: { code } })));
});
test("NS-071 review binds exact UTF8 bytes, base, assignments and allowed paths", () => {
  const empty = { schemaVersion: 1, revision: "0", editions: [] } as const;
  const check = (r: DesktopAssignment, body = manifest) =>
    verifyAssignment(r, base, body, { ...empty, editions: [] });
  assert.deepEqual(check(result).next, catalog);
  assert.throws(() => check(result, manifest.trim()));
  for (const extra of [
    { base: head },
    { paths: [...result.paths, "src/content/published.json"] },
    { reviewId: "" },
    { catalogSha256: "" },
    { revision: "2" },
    { entry: { ...entry, release: { ...entry.release, title: "substitution" } } },
  ])
    assert.throws(() => check({ ...result, ...extra }));
});
test("NS-071 expired preview and off-site links cannot authorize publication", () => {
  const url = "http://127.0.0.1:5532/" + "a".repeat(48) + "/";
  const p = { url, release: url + "#/desktop", expiresAt: new Date(Date.now() + 590000).toISOString() };
  assert(previewValid(p));
  for (const extra of [
    { expiresAt: new Date(0).toISOString() },
    { url: "https://example.org/" },
    { release: url + "#/mobile" },
  ])
    assert(!previewValid({ ...p, ...extra }));
});
test("NS-071 Mobile → Desktop → Mobile, pause, consent replacement, cancellation and FIFO", async (t) => {
  const db = new DatabaseSync(":memory:");
  initQueue(db);
  const mobile = (draftId: string) =>
    enqueue(
      db,
      {
        draftId,
        approval: {
          repository,
          base,
          mode: "manual",
          rights: true,
          publicOnly: true,
          revision: 1,
          at: "now",
          content: "",
          reviewId: "id",
          assignmentHash: hash("data"),
        },
      },
      "data",
      draftId,
    );
  const a = mobile("one"),
    b = enqueueDesktop(db, receipt),
    c = mobile("two");
  const read = (): never => {
    throw Error("unexpected Mobile access");
  };
  const remote = new (class extends GitHub {
    override async inspect() {
      return {};
    }
    override async api(_: AbortSignal, path: string) {
      return path ? { sha: head } : true;
    }
  })();
  const q = new Queue(db, read, "", "", undefined, remote);
  t.after(async () => {
    await q.close();
    db.close();
  });
  assert.deepEqual(
    q.list().map((j) => j.orientation),
    ["mobile", "desktop", "mobile"],
  );
  assert.equal(q.list()[2].blocker?.id, a);
  assert.throws(() => enqueueDesktop(db, receipt));
  const done = jobs(db)[0];
  done.stage = "live";
  save(db, done);
  db.exec("INSERT INTO publication_pause VALUES (1)");
  await q.tick(Infinity);
  assert.equal(q.list()[0].stage, "preparing");
  q.command(b, "resumeQueue");
  await q.tick(Infinity);
  assert(q.list()[0].needsConsent);
  const next = enqueueDesktop(db, { ...receipt, draft: { ...receipt.draft, revision: 2 } });
  assert.deepEqual(
    q
      .list()
      .slice(0, 2)
      .map((j) => j.id),
    [next, c],
  );
  q.command(next, "cancel");
  assert.equal(q.list()[0].id, c);
});

const steps = [
  "Validate backend import and production projection",
  "Build once for browser tests and Pages",
  "Check release-only changes against the merge base",
  "Match the build checked by the browsers",
  "Deploy verified artifact",
  "Verify the deployed revision, routes and download bytes",
];
const names = [
  "backend",
  "postgres-regression",
  "postgres-browser",
  "component-gate",
  "route",
  "static",
  "chromium",
  "firefox",
  "webkit",
  "visual",
  "verify",
  "deploy",
  "readback",
];
const checks = (sha: string) => names.map((name) => ({ name, head_sha: sha, conclusion: "success", steps }));
test("NS-071 NDV-053 requires all planned jobs and real deployment steps, including on first upload", () => {
  for (const name of names) {
    const jobs = checks(merge);
    jobs.find((j) => j.name === name)!.conclusion = "skipped";
    assert(!verifiedJobs(jobs, merge, names.indexOf(name) < 4, true, true), name);
  }
  assert(!verifiedJobs(checks(head), merge, false, true, true));
  assert(
    !verifiedJobs(
      checks(merge).map((j) => ({ ...j, steps: steps.slice(0, -1) })),
      merge,
      false,
      true,
      true,
    ),
  );
});
function fixture() {
  const job = {
    pr: 27,
    branch: "release/sample",
    approval: { base },
    merged: merge,
    proof: { sha: head },
    desktop: receipt,
  } as Job;
  const state = {
    disabled: false,
    stale: false,
    changed: false,
    badFile: false,
    other: false,
    timeout: false,
    skip: false,
  };
  let reads = 0;
  const api = async (_: AbortSignal, path: string) => {
    if (state.timeout) throw Error("timeout");
    if (path === "/branches/main") return ++reads > 1 && state.changed ? head : merge;
    if (path.includes("/workflows/")) {
      const pr = path.includes("pull_request");
      return [
        {
          event: pr ? "pull_request" : "push",
          id: pr ? 1 : 2,
          head_sha: pr ? head : merge,
          head_branch: pr ? job.branch : "main",
          status: "completed",
          conclusion: "success",
          prs: [],
        },
      ];
    }
    if (path.includes("/jobs"))
      return checks(path.includes("/1/") ? head : merge).filter((c) => !state.skip || c.name !== "deploy");
    throw Error(path);
  };
  const paths: string[] = [];
  const get = async (path: string) => {
    paths.push(path);
    if (path.startsWith("revision")) return Response.json({ revision: state.stale ? base : merge });
    if (path.startsWith("#/desktop"))
      return new Response(
        'id="app" name="ndv-revision" content="' +
          merge +
          '" ' +
          (state.disabled ? "" : 'name="ndv-desktop" content="available"'),
      );
    if (path === catalogPath) return Response.json(state.other ? { ...catalog, editions: [] } : catalog);
    return new Response(state.badFile ? Buffer.alloc(bytes.length) : bytes);
  };
  const snapshot = async () => ({
    text: serialize(catalog),
    blobs: new Map([["app/desktop/" + file.path, gitBlob(bytes)]]),
  });
  return {
    state,
    paths,
    job,
    api,
    get,
    snapshot,
    read: () => desktopLive(api, get, "https://example.org/", job, s, undefined, snapshot),
  };
}
for (const key of ["disabled", "stale", "changed", "badFile", "other", "skip", "timeout"] as const) {
  test("NS-071 Live fails closed and recovers after " + key, async () => {
    const { state, read, paths } = fixture();
    state[key] = true;
    if (key === "timeout") await assert.rejects(read());
    else assert(!("links" in (await read())));
    state[key] = false;
    assert("links" in (await read()));
    assert(paths.includes("#/desktop") && paths.includes("#/desktop?view=" + slug));
  });
}
test("NS-071 refresh isolates stale checkout, keeps Mobile on a pre-057 CLI and checks main twice", async (t) => {
  const { mkdtemp, mkdir, rm, readdir } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { inspect } = await import("../server/publishing.ts");
  const root = await mkdtemp(join(tmpdir(), "ns071-check-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "site");
  await mkdir(join(path, ".git"), { recursive: true });
  const data = {
    themes: ["Future"],
    lighting: ["Moon"],
    hair: ["Red"],
    colors: { Red: "#ff0000" },
    limits: { master: 40, download: 30, output: 20, edge: 10 },
    roles: ["thumb", "preview", "download"],
    operations: discovery.operations,
    ratios: [12, 19.5],
    format: "NS-007",
    maxSceneBytes: 100,
    withdraw: false,
    focus: "normalized",
    text: "English",
    slug: "^[a-z]+$",
    asset: "./releases/{release}/{work}-{role}.webp",
  };
  let checked = 0;
  const run: Parameters<typeof inspect>[2] = async (_, args, cwd, code, input) => {
    if (args.includes("config")) return "https://github.com/" + repository + ".git";
    if (args.includes("--is-inside-work-tree") || args.includes(".permissions.push")) return "true";
    if (args.includes("--is-shallow-repository")) return "false";
    if (args.includes("fetch")) assert.equal(cwd, root);
    if (args.includes(".commit.sha")) checked++;
    if (input) {
      assert.equal(cwd, join(root, "checkout", "app"));
      if (JSON.parse(input).orientation)
        return JSON.stringify({ version: 1, ok: false, error: { code: "INVALID_REQUEST" } });
      return JSON.stringify({ version: 1, ok: true, data });
    }
    return args.includes("-C") ? base : head;
  };
  const result = await inspect(path, root, run, "22.22.0", true);
  assert("desktop" in result && result.desktop && "message" in result.desktop);
  assert("data" in result && result.data && result.sha === head);
  assert.equal(checked, 2);
  assert.deepEqual(await readdir(path), [".git"]);
});
test("NS-071 changed PR HEAD never bypasses review, first catalog must be added", async () => {
  const j = {
    id: "test",
    branch: "release/test",
    desktop: receipt,
    proof: { desktop: true, sha: head, addedCatalog: true, files: ["app/" + catalogPath] },
    approval: { repository, base },
  } as Job;
  const p = {
    head,
    repo: repository,
    target: repository,
    branch: j.branch,
    base: "main",
    baseSha: base,
    number: 8,
    commits: 1,
    changed_files: 1,
    merged: false,
    merged_at: null,
    state: "open",
    draft: false,
  };
  let status = "added";
  const api = new (class extends GitHub {
    override async api(_: AbortSignal, path: string) {
      if (path.includes("?state=")) return [8];
      if (path.includes("/files?")) return [{ filename: "app/" + catalogPath, status }];
      return p;
    }
  })();
  assert.equal((await api.inspect(j, s)).head, head);
  status = "modified";
  await assert.rejects(api.inspect(j, s));
  status = "added";
  p.head = merge;
  await assert.rejects(api.inspect(j, s));
  assert.equal(j.divergence?.head, merge);
});
test("NS-071 mixed queue advances only after actual Live evidence and restores a late deployment", async (t) => {
  const db = new DatabaseSync(":memory:");
  initQueue(db);
  const order: string[] = [];
  const mobile = (draftId: string) =>
    enqueue(
      db,
      {
        draftId,
        approval: {
          repository,
          base,
          mode: "manual",
          rights: true,
          publicOnly: true,
          revision: 1,
          at: "now",
          content: "",
          reviewId: "id",
          assignmentHash: hash("data"),
        },
      },
      "data",
      draftId,
    );
  mobile("one");
  enqueueDesktop(db, receipt);
  mobile("two");
  let ready = false;
  const remote = new (class extends GitHub {
    override async inspect(j: Job) {
      order.push(j.draftId);
      return { pr: 4, merged: merge };
    }
    override async live(j: Job) {
      return j.desktop && !ready ? { message: "pending" } : { message: "Live", links: ["url"] };
    }
  })();
  const start = () =>
    new Queue(
      db,
      () => {
        throw Error("unexpected Mobile access");
      },
      "",
      "",
      undefined,
      remote,
    );
  let q = start();
  t.after(async () => {
    await q.close();
    db.close();
  });
  for (let i = 0; i < 5; i++) await q.tick(Infinity);
  assert.deepEqual(order, ["one", "desktop:a"]);
  assert.equal(q.list()[0].stage, "deploying");
  await q.close();
  q = start();
  ready = true;
  for (let i = 0; i < 3; i++) await q.tick(Infinity);
  assert.deepEqual(order, ["one", "desktop:a", "two"]);
  assert(q.list().every((j) => j.stage === "live"));
});

test("NS-071 R2 pins merge and main independently, including a newer catalog", async () => {
  const f = fixture(),
    newer = "4".repeat(40);
  const api = async (signal: AbortSignal, path: string) =>
    path === "/branches/main"
      ? newer
      : path.startsWith("/compare/")
        ? "ahead"
        : f
            .api(signal, path.replace(newer, merge))
            .then((v) => JSON.parse(JSON.stringify(v).replaceAll(merge, newer)));
  const updated = {
    ...catalog,
    revision: "2",
    editions: [entry, { ...entry, release: { ...entry.release, id: "another" } }],
  };
  const seen: string[] = [];
  const get = async (path: string) =>
    path === catalogPath
      ? Response.json(updated)
      : new Response((await (await f.get(path)).text()).replaceAll(merge, newer));
  const read = async (text = serialize(catalog), next = serialize(updated), changed = false) =>
    desktopLive(api, get, "https://example.org/", f.job, s, head, async (_, rev) => {
      seen.push(rev);
      const snapshot = await f.snapshot();
      if (changed && rev === newer) snapshot.blobs.clear();
      return { ...snapshot, text: rev === merge ? text : next };
    });
  assert("links" in (await read()));
  assert.deepEqual(seen, [merge, newer]);
  for (const body of [
    "{",
    "not JSON",
    serialize(catalog).slice(0, -2),
    serialize({ ...catalog, other: true }),
  ])
    await assert.rejects(read(body));
  for (const next of [
    serialize({ ...updated, editions: [] }),
    serialize({ ...updated, revision: "1" }),
    serialize({ ...updated, revision: "0" }),
    serialize({ ...updated, editions: [entry, entry] }),
  ])
    await assert.rejects(read(undefined, next));
  await assert.rejects(read(undefined, undefined, true));
});

test("NS-071 R2 large Git catalog is exact, sparse and pinned to the requested commit", async (t) => {
  const { mkdtemp, mkdir, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { pathToFileURL } = await import("node:url");
  const { execFileSync } = await import("node:child_process");
  const { snapshotReader } = await import("../server/publicationSnapshot.ts");
  const dir = await mkdtemp(join(tmpdir(), "ns071-git-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: dir, windowsHide: true, encoding: "utf8" }).trim();
  git("init", "--quiet");
  git("config", "core.autocrlf", "false");
  git("config", "uploadpack.allowFilter", "true");
  git("config", "uploadpack.allowAnySHA1InWant", "true");
  const path = "app/" + catalogPath;
  await mkdir(join(dir, "app/desktop/media"), { recursive: true });
  const large = {
    ...catalog,
    editions: [
      entry,
      ...Array.from({ length: 900 }, (_, i) => ({
        ...entry,
        release: { ...entry.release, id: "other-" + i },
      })),
    ],
  };
  const text = serialize(large);
  assert(Buffer.byteLength(text) > 1024 * 1024);
  await writeFile(join(dir, path), text);
  const image = "app/desktop/" + file.path;
  await writeFile(join(dir, image), bytes);
  await writeFile(join(dir, "app/desktop/media/other.png"), "other");
  const commit = () => {
    git("add", "app");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.org",
      "-c",
      "commit.gpgSign=false",
      "commit",
      "-qm",
      "fixture",
    );
    return git("rev-parse", "HEAD");
  };
  const sha = commit();
  await writeFile(join(dir, path), "{");
  commit();
  const read = snapshotReader(pathToFileURL(dir).href);
  const actual = await read(s, sha, path, [image]);
  assert.equal(actual.text, text);
  assert.deepEqual(actual.blobs, new Map([[image, gitBlob(bytes)]]));
  const f = fixture();
  const j = structuredClone(f.job);
  j.desktop!.result.catalogSha256 = hash(text);
  assert(
    "links" in
      (await desktopLive(
        f.api,
        async (path) => (path === catalogPath ? Response.json(large) : f.get(path)),
        "https://example.org/",
        j,
        s,
        head,
        async () => actual,
      )),
  );
  await assert.rejects(read(AbortSignal.abort(), sha, path, [image]));
  await assert.rejects(read(s, "HEAD", path, [image]));
});

test("NS-071 R2 Pages rejects truncation, invalid UTF-8, oversize, timeout and cancellation", async () => {
  const { pagesJson, catalogLimit } = await import("../server/publicationSnapshot.ts");
  await assert.rejects(pagesJson(new Response('{"x":'), s));
  await assert.rejects(pagesJson(new Response("{}", { headers: { "Content-Length": "3" } }), s));
  await assert.rejects(pagesJson(new Response(Uint8Array.from([34, 255, 34])), s));
  const chunk = new Uint8Array(1024 ** 2);
  let count = 0;
  await assert.rejects(
    pagesJson(
      new Response(
        new ReadableStream({
          pull(c) {
            count++;
            c.enqueue(chunk);
          },
        }),
      ),
      s,
    ),
    /32 МиБ/,
  );
  assert(count <= catalogLimit / chunk.length + 2);
  const controller = new AbortController();
  const hanging = () =>
    new Response(
      new ReadableStream({
        start(c) {
          c.enqueue(Buffer.from("{}"));
        },
      }),
    );
  const cancelled = pagesJson(hanging(), controller.signal);
  controller.abort();
  await assert.rejects(cancelled, { name: "AbortError" });
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    await assert.rejects(pagesJson(hanging(), AbortSignal.timeout(20)), { name: "TimeoutError" });
  } finally {
    clearTimeout(timer);
  }
});

for (const manual of [false, true])
  test("NS-071 R2 restart after Git outage, 100 FIFO jobs, no repeat PR, manual=" + manual, async (t) => {
    const { mkdtemp, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const root = await mkdtemp(join(tmpdir(), "ns071-restart-")),
      path = join(root, "queue.sqlite");
    let db = new DatabaseSync(path);
    initQueue(db);
    const first = enqueueDesktop(db, receipt);
    const original = jobs(db)[0];
    Object.assign(original, {
      stage: "deploying",
      merged: merge,
      pr: 27,
      exposed: true,
      pushed: true,
      proof: { desktop: true, sha: head, files: ["app/" + catalogPath], addedCatalog: true },
    });
    save(db, original);
    const other = Array.from({ length: 99 }, (_, i) =>
      enqueue(db, { draftId: "d" + i, approval: original.approval }, original.assignment, "next"),
    );
    const f = fixture();
    f.job.branch = original.branch;
    let offline = true,
      writes = 0,
      reads = 0;
    const remote = new (class extends GitHub {
      override snapshot = async () => {
        reads++;
        if (offline) throw Error("Git unavailable");
        return f.snapshot();
      };
      override async api(signal: AbortSignal, path: string, _filter?: string, body?: object): Promise<any> {
        if (body) writes++;
        if (path.startsWith("/pulls?")) return [27];
        if (path === "/pulls/27")
          return {
            number: 27,
            repo: repository,
            target: repository,
            branch: original.branch,
            base: "main",
            baseSha: base,
            commits: 1,
            head,
            state: "closed",
            merged: true,
            merged_at: "2026-01-01T00:00:00Z",
            merge_commit_sha: merge,
          };
        return f.api(signal, path);
      }
      override async get(path: string) {
        return f.get(path);
      }
      override async push() {
        writes++;
      }
      override async create() {
        writes++;
        return 42;
      }
      override async merge() {
        writes++;
        return undefined;
      }
    })();
    const start = () =>
      new Queue(
        db,
        () => {
          throw Error("unexpected import");
        },
        "",
        "",
        undefined,
        remote,
      );
    let q = start();
    t.after(async () => {
      await q.close();
      db.close();
      await rm(root, { recursive: true, force: true });
    });
    await q.tick(Infinity);
    assert.equal(jobs(db)[0].failures, 1);
    assert.equal(q.list()[1].blocker?.id, first);
    await q.close();
    db.close();
    db = new DatabaseSync(path);
    q = start();
    offline = false;
    if (manual) {
      const preview = await q.auditPublication(first, "preview");
      assert(preview.live);
      await q.auditPublication(first, "apply", preview.token);
      assert(q.paused());
      q.command(other[0], "resumeQueue");
    } else await q.tick(Infinity);
    assert.equal(jobs(db)[0].stage, "live");
    assert.deepEqual(
      q
        .list()
        .slice(0, 99)
        .map((j) => j.id),
      other,
    );
    assert.equal(q.list()[0].position, 1);
    assert.equal(reads, manual ? 3 : 2);
    assert.equal(writes, 0);
  });
