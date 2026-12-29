import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  Queue,
  Changed,
  initQueue,
  enqueue,
  jobs,
  hash,
  authorize,
  type Job,
  type Evidence,
} from "../server/publication.ts";
import { GitHub } from "../server/releaseRemote.ts";
import { Failure, repository } from "../server/publishing.ts";
import { fingerprint } from "../server/releaseReview.ts";
import type { ReleaseDraft } from "../src/releaseDraft.ts";

const base = "1".repeat(40),
  head = "2".repeat(40),
  merged = "3".repeat(40);
const proof = {
  sha: head,
  entry: { release: { id: "edition" } },
  assets: [{ bytes: 3, sha256: hash("abc"), url: "./releases/x/x.webp" }],
  routes: ["#/collections/edition"],
  files: ["catalog", "image"],
} as unknown as Evidence;
const scenarios: Record<string, string> = {
  manual: "live",
  "safe fallback": "live",
  auto: "live",
  offline: "failed",
  auth: "failed",
  rights: "failed",
  limit: "failed",
  "lost push": "live",
  "lost create": "live",
  "lost merge": "live",
  "failed CI": "failed",
  "missing CI": "failed",
  "foreign HEAD": "review",
  main: "review",
  closed: "review",
  deleted: "review",
  timeout: "failed",
  partial: "failed",
  cache: "failed",
  newer: "live",
  reviewId: "review",
  source: "review",
  contract: "review",
  mode: "review",
  edit: "review",
  double: "live",
  cancel: "cancelled",
  "cancel pushed": "cancelled",
  diff: "review",
  repeat: "live",
  conflict: "review",
  protection: "review",
  retry: "live",
  deployment: "failed",
  restart: "live",
  "late base": "review",
  "late checks": "failed",
  "late head": "review",
  "atomic mismatch": "review",
  "wrong CI": "failed",
  "missing gate": "failed",
  "missing edition": "failed",
};
for (const [scenario, expected] of Object.entries(scenarios))
  test("NS-049E " + scenario, async () => {
    const db = new DatabaseSync(":memory:");
    initQueue(db);
    db.exec("CREATE TABLE drafts(id TEXT,body TEXT,revision INTEGER,checksum TEXT)");
    const mode = scenario === "manual" ? "manual" : "auto";
    const d = { draftId: "d", revision: 2, picks: [], metadata: null } as unknown as ReleaseDraft;
    d.approval = {
      mode,
      repository,
      base,
      content: fingerprint(d),
      reviewId: "r",
      revision: 1,
      at: "now",
      rights: true,
      publicOnly: true,
      assignmentHash: hash("a"),
    };
    const add = () => enqueue(db, d, "a", "Edition");
    add();
    if (scenario === "double") assert.throws(add);
    let pushes = 0,
      creates = 0,
      merges = 0,
      imports = 0,
      branch = "",
      pr = 0,
      merge = "",
      calls = 0;

    let inspections = 0,
      checks = 0,
      permissions = 0;
    class Fake extends GitHub {
      override snapshot = async (_s:AbortSignal,rev:string,index:string) => {
        assert.equal(index,"app/src/content/published.json");
        assert.equal(rev,scenario==="newer" ? "4".repeat(40) : merged);
        return {text:JSON.stringify(scenario==="missing edition" ? [] : [proof.entry]), blobs:new Map<string,string>()};
      };
      // Test-only service that atomically compares both refs.
      override async merge(j: Job, s: AbortSignal) {
        if (scenario === "safe fallback") return super.merge(j, s);
        const currentBase = scenario === "atomic mismatch" ? merged : base;
        if (currentBase !== j.approval.base) throw new Changed("main");
        assert.equal(j.mode, "auto");
        assert.equal(j.approval.mode, "auto");
        assert.equal(j.approval.base, base);
        assert.equal(j.proof?.sha, head);
        return ((await this.api(s, "/pulls/1/merge")) as { sha: string }).sha;
      }
      override async permissions() {
        if (scenario === "late base" && pr && ++permissions === 3) throw new Changed("main");
        if (scenario === "offline") throw new Failure("github");
        if (scenario === "auth" || scenario === "rights" || scenario === "limit") throw new Failure(scenario);
        if (scenario === "main" && pr) throw new Changed("main");
        if (scenario === "retry" && calls++ === 0) throw new Failure("auth");
      }
      override async inspect(j: Job, s: AbortSignal) {
        if (scenario === "late head" && pr && ++inspections === 2) return { head: merged, pr, clean: true };
        if (scenario === "deleted" && branch) return {};
        return super.inspect(j, s);
      }
      override async api(s: AbortSignal, path: string) {
        const rev = scenario === "newer" ? "4".repeat(40) : merged;
        if (path.startsWith("/pulls?")) return pr ? [pr] : [];
        if (path.startsWith("/git/")) return branch ? [{ ref: "refs/heads/" + branch, sha: head }] : [];
        if (path === "/pulls") {
          pr = ++creates;
          if (scenario === "lost create") throw Error();
          return pr;
        }
        if (path.endsWith("/merge")) {
          merges++;
          merge = merged;
          if (scenario === "lost merge") throw Error();
          return { merged: true, sha: merge };
        }
        if (path.includes("/files?"))
          return [
            { filename: "catalog", status: "modified" },
            { filename: scenario === "diff" ? "private" : "image", status: "added" },
          ];
        if (path === "/pulls/1")
          return {
            repo: repository,
            target: repository,
            branch,
            head: scenario === "foreign HEAD" ? base : head,
            base: "main",
            baseSha: base,
            commits: 1,
            changed_files: 2,
            number: pr,
            state: merge || scenario === "closed" ? "closed" : "open",
            merged_at: merge ? "2026-03-01T10:00:00Z" : null,
            merged: !!merge,
            merge_commit_sha: merge,
            mergeable: scenario !== "conflict",
            mergeable_state: scenario === "protection" ? "blocked" : "clean",
          };
        if (scenario === "late checks" && path.startsWith("/actions/workflows") && ++checks >= 3) return [];
        if (path.startsWith("/actions/workflows"))
          return scenario === "missing CI"
            ? []
            : [
                {
                  id: 1,
                  status: merge && scenario === "timeout" ? "pending" : "completed",
                  head_sha: merge ? rev : scenario === "wrong CI" ? base : head,
                  head_branch: branch,
                  prs: [1],
                  conclusion:
                    scenario === "failed CI" || (merge && scenario === "deployment") ? "failure" : "success",
                },
              ];
        if (path.startsWith("/actions/runs"))
          return ["verify", "backend", "deploy", "readback"].map((name) => ({
            name,
            head_sha: merge ? rev : head,
            conclusion: "success",
            steps: scenario === "missing gate" ? [] : ["Check release-only changes against the merge base"],
          }));
        if (path === "/branches/main") return rev;
        if (path.startsWith("/compare/")) return "ahead";

        throw Error(path);
      }
      override async get(path: string) {
        const rev = scenario === "newer" ? "4".repeat(40) : merged;
        if (path.startsWith("revision"))
          return Response.json({
            revision: scenario === "cache" ? base : rev,
            releases: [{ release: "edition", links: proof.routes, assets: proof.assets }],
          });
        if (path.startsWith("#")) return new Response('id="app" content="' + rev + '"');
        return new Response(scenario === "partial" ? "ab" : "abc");
      }
    }
    class Trial extends Queue {
      override async check(j: Job): ReturnType<Queue["check"]> {
        if (scenario === "mode") j.mode = "manual";
        if (scenario === "edit") d.revision++;
        if (scenario === "reviewId") d.approval!.reviewId = "changed";
        authorize(j, d, "a");
        if (["contract", "source"].includes(scenario)) throw new Changed(scenario);
        return {} as Awaited<ReturnType<Trial["check"]>>;
      }

      override async prepare(j: Job, s: AbortSignal) {
        await this.check(j);
        imports++;
        j.proof = proof;
        j.stage = "creating";
        j.exposed = true;
        branch = j.branch;
        pushes++;
        if (scenario === "lost push") throw Error();
        j.pushed = true;
      }
    }
    const fake = new Fake();
    for (let n = 0; n < 40; n++) {
      const q = new Trial(db, () => d, "", "", undefined, fake);
      const j = jobs(db)[0];
      if (j.stage !== "live") assert.equal(j.links, undefined);
      if ((!n && scenario === "cancel") || (n === 1 && scenario === "cancel pushed"))
        await q.command(j.id, "cancel");
      if (j.stage === "waiting" && mode === "manual") merge = merged;
      if (j.stage === "waiting" && scenario === "safe fallback") {
        assert.equal(j.mode, "auto");
        assert.equal(j.pr, 1);
        assert.match(j.message!, /Автослияние недоступно/);
        merge = merged;
      }
      if (j.stage === "failed" && scenario === "retry") q.command(j.id, "retry");
      await Promise.all([q.tick(Infinity), q.tick(Infinity)]);
      await q.close();
    }
    const j = jobs(db)[0];
    console.log(
      "MATRIX",
      JSON.stringify({
        scenario,
        state: j.stage,
        branches: Number(!!branch),
        pushes,
        creates,
        merges,
        imports,
        reimports: Math.max(0, imports - 1),
      }),
    );
    assert.equal(j.stage, expected);
    assert.ok(pushes <= 1 && creates <= 1 && imports <= 1);
    assert.equal(merges, mode === "auto" && scenario !== "safe fallback" && j.merged ? 1 : 0);
    if (expected === "live") {
      assert.equal(creates, 1);
      assert.equal(j.links?.length, 1);
    }
    if (scenario === "repeat") assert.throws(add);
    db.exec("UPDATE publications SET body='{}'");
    assert.throws(() => jobs(db), /Повреждена/);
    db.close();
  });
test("NS-049E queued releases serialize and an intervening main change invalidates both approvals", async () => {
  const db = new DatabaseSync(":memory:");
  initQueue(db);
  db.exec("CREATE TABLE drafts(id TEXT,body TEXT,revision INTEGER,checksum TEXT)");
  const drafts = ["one", "two"].map((draftId) => {
    const d = { draftId, revision: 2, picks: [] } as unknown as ReleaseDraft;
    d.approval = {
      mode: "auto",
      repository,
      base,
      content: fingerprint(d),
      reviewId: "r",
      revision: 1,
      at: "now",
      rights: true,
      publicOnly: true,
      assignmentHash: hash("a"),
    };
    enqueue(db, d, "a", "Test");
    return d;
  });
  const seen: string[] = [];
  const q = new Queue(
    db,
    (id) => drafts.find((d) => d.draftId === id)!,
    "",
    "",
    undefined,
    new (class extends GitHub {
      override async inspect(j: Job) {
        seen.push(j.draftId);
        return {};
      }
      override async api(_: AbortSignal, path: string) {
        return path ? { sha: merged, protected: false } : true;
      }
    })(),
  );
  await Promise.all([q.tick(), q.tick()]);
  assert.deepEqual(seen, ["one"]);
  assert.deepEqual(
    jobs(db).map((x) => x.stage),
    ["review", "preparing"],
  );
  await q.tick();
  assert.deepEqual(seen, ["one", "two"]);
  assert.deepEqual(
    jobs(db).map((x) => x.stage),
    ["review", "review"],
  );
  assert.ok(drafts.every((d) => !d.approval));
  await q.close();
  db.close();
});
