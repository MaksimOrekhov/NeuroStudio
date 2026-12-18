import { test } from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { createFakeApp, createFixture } from "./fixtures/uiFixture.ts";
import { deferred, H } from "./fixtures/reliability.ts";
import { listRuns } from "../server/runs.ts";
import { titleOf, selectableSingles } from "../web/src/lib.ts";
import { exportUrl } from "../web/src/api.ts";
import { thumbnailRetry } from "../web/src/thumbRetry.ts";
import * as S from "../web/src/store.ts";

test("history uses collection titles for translated and legacy plans", async () => {
  const fx = await createFixture();
  const runs = await listRuns(fx.batchesDir, 20, undefined, fx.collectionsDir);
  const titles = runs.flatMap(r => r.results?.map(c => c.title) ?? []);
  assert.ok(titles.includes("Утренний паром"));
  assert.ok(titles.includes("Saltglass Conservatory"));
  assert.equal(titleOf({ titleRu: "  ", title: " Original " }), "Original");
  assert.equal(titleOf({ title: " ", id: "legacy" }), "legacy");
});

test("explicit select all, selected PNG export and multi-variant protection", async t => {
  const fx = await createFixture();
  const { app } = await createFakeApp({ fx, port: 8787, webDist: resolve("web/public") });
  const original = globalThis.fetch;
  t.after(async () => { globalThis.fetch = original; await app.close(); });
  globalThis.fetch = async (target, init) => {
    const res = await app.inject({ url: String(target), method: (init?.method ?? "GET") as "GET" | "POST",
      headers: { ...H, "content-type": "application/json" }, payload: init?.body as string });
    return new Response(res.body, { status: res.statusCode });
  };
  await S.loadCollections();
  const single = S.resultCollection("2026-11-09-greenhouse")!;
  const multi = S.resultCollection("2026-11-10-ferry")!;
  const prior = JSON.stringify(multi.selections);
  assert.equal(selectableSingles(multi).length, 0);
  await S.selectAll(multi);
  assert.equal(JSON.stringify(multi.selections), prior);
  assert.ok(selectableSingles(single).length);
  const saving = S.selectAll(single);
  assert.equal(S.pendingExportCount[single.id], single.frameCount);
  await saving;
  assert.equal(single.export.resolved, single.frameCount);
  assert.equal(selectableSingles(single).length, 0);
  const zip = await app.inject({ url: exportUrl(single.id), headers: H });
  assert.equal(zip.headers["content-type"], "application/zip");
  assert.equal(zip.rawPayload.subarray(0, 2).toString(), "PK");
  const icon = await app.inject({ url: "/favicon.ico", headers: H });
  assert.equal(icon.headers.location, "/favicon.svg");
  assert.equal((await app.inject({ url: "/favicon.svg", headers: H })).statusCode, 200);
});

test("ZIP pending count tracks distinct frames and falls back to confirmed selections after errors", async t => {
  const fx = await createFixture();
  const { app } = await createFakeApp({ fx, port: 8787 });
  const original = globalThis.fetch;
  t.after(async () => { globalThis.fetch = original; await app.close(); });
  let gate: { frame: number; fail: boolean; release: Promise<void> } | undefined;
  globalThis.fetch = async (target, init) => {
    const url = String(target);
    if (url.endsWith("/selection") && gate) {
      const { frame, fail, release } = gate;
      if (JSON.parse(String(init?.body)).frame === frame) {
        await release;
        if (fail) return new Response(JSON.stringify({ error: "Write failed" }), { status: 500 });
      }
    }
    const res = await app.inject({ url, method: (init?.method ?? "GET") as "GET" | "PUT",
      headers: { ...H, "content-type": "application/json" }, payload: init?.body as string });
    return new Response(res.body, { status: res.statusCode });
  };
  await S.loadCollections();
  const multi = S.resultCollection("2026-11-10-ferry")!;
  const single = S.resultCollection("2026-11-09-greenhouse")!;

  async function checkPending(frame: number, variant: number, expected: number, fail = false) {
    const delay = deferred<void>();
    gate = { frame, fail, release: delay.promise };
    const saving = S.chooseBest(multi, frame, variant);
    try {
      assert.equal(S.pendingExportCount[multi.id], expected);
      assert.equal(S.bestBusy[multi.id], true);
    } finally {
      delay.resolve();
      await saving;
      gate = undefined;
    }
    assert.equal(S.pendingExportCount[multi.id], undefined);
    assert.equal(S.bestBusy[multi.id], false);
  }

  await checkPending(2, 1, 3);
  await checkPending(4, 1, 4);
  await checkPending(1, 1, 4);
  assert.equal(multi.selections[1], 1);
  assert.equal(multi.export.resolved, 4);
  await checkPending(1, 2, 4, true);
  assert.ok(S.bestError[multi.id]);
  assert.equal(multi.selections[1], 1);
  assert.equal(multi.export.resolved, 4);
  await checkPending(1, 1, 3);
  assert.equal(multi.selections[1], undefined);
  assert.equal(multi.export.resolved, 3);

  const delay = deferred<void>();
  gate = { frame: 2, fail: true, release: delay.promise };
  const saving = S.selectAll(single);
  try {
    assert.equal(S.pendingExportCount[single.id], 3);
  } finally {
    delay.resolve();
    await saving;
  }
  assert.ok(S.bestError[single.id]);
  assert.deepEqual({ ...single.selections }, { "1": 1 });
  assert.equal(single.export.resolved, 1);
  assert.equal(S.pendingExportCount[single.id], undefined);
  assert.equal(S.bestBusy[single.id], false);
  gate = undefined;
  await S.selectAll(single);
  assert.equal(single.export.resolved, 3);
});

test("thumbnail retries back off, stop on missing files, reset manually and cancel pending work", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let loads = 0, failures = 0;
  const retry = thumbnailRetry(() => loads++, () => failures++);
  for (const delay of [600, 1500, 3500]) {
    const before = loads;
    retry.failed(503);
    t.mock.timers.tick(delay - 1);
    assert.equal(loads, before);
    t.mock.timers.tick(1);
    assert.equal(loads, before + 1);
  }
  retry.failed();
  assert.equal(failures, 1);
  retry.reset();
  retry.failed(404);
  assert.equal(failures, 2);
  retry.reset();
  retry.failed();
  t.mock.timers.tick(600);
  assert.equal(loads, 4);
  retry.failed();
  retry.reset();
  t.mock.timers.tick(10000);
  assert.equal(loads, 4);
});
