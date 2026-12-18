import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CodexError } from "../src/codex.ts";
import { elapsed, failedBeforeImages, historyCount, stage } from "../web/src/activity.ts";
import { defaultForm } from "../web/src/request.ts";
import * as S from "../web/src/store.ts";
import { deferred, H, until } from "./fixtures/reliability.ts";
import { createFakeApp, createFixture, type FakeBehaviour } from "./fixtures/uiFixture.ts";

async function setup(t: TestContext, behaviour: FakeBehaviour) {
  const fx = await createFixture();
  const fake = await createFakeApp({ fx, port: 8787, behaviour });
  const calls: string[] = [];
  const original = globalThis.fetch;
  let offline = false;
  let hold: { url: string; captured: ReturnType<typeof deferred<void>>; release: ReturnType<typeof deferred<void>> } | undefined;
  globalThis.fetch = async (target, init) => {
    const url = String(target);
    calls.push(url);
    if (offline) throw new TypeError("offline");
    const result = await fake.app.inject({
      method: (init?.method ?? "GET") as "GET" | "POST" | "PUT", url,
      headers: { ...H, "content-type": "application/json" }, payload: init?.body as string,
    });
    if (hold?.url === url) {
      const gate = hold;
      hold = undefined;
      gate.captured.resolve();
      await gate.release.promise;
    }
    return new Response(result.body, { status: result.statusCode });
  };
  Object.assign(S.ui, { view: "create", openCollection: null });
  Object.assign(S.app, { status: null, runs: [], collections: [], extra: null, connection: "ok" });
  S.ui.library.expanded = false;
  Object.assign(S.form, defaultForm());
  t.after(async () => {
    globalThis.fetch = original;
    await fake.app.close();
  });
  const tick = async () => {
    await S.refreshStatus();
    await S.refreshResults();
  };
  return { ...fake, fx, calls, tick, disconnect: (value: boolean) => { offline = value; },
    pause(url: string) {
      hold = { url, captured: deferred(), release: deferred() };
      return hold;
    },
  };
}

test("accepted batch opens Activity once, retains edits across late reads and survives disconnection", async t => {
  const plan = deferred(), second = deferred(), third = deferred();
  const e = await setup(t, {
    beforePlan: () => plan.promise,
    beforeImage: async n => { if (n === 2) await second.promise; if (n === 3) await third.promise; },
  });
  t.after(() => { plan.resolve(); second.resolve(); third.resolve(); });
  assert.equal(await S.startGeneration(), true);
  assert.equal(S.ui.view, "activity");
  assert.match(stage(S.run.value!), /Codex/);
  plan.resolve();
  await until(() => e.seen.submit === 2 && e.runner.state.currentFrame === 2);
  await e.tick();
  const id = e.runner.state.collectionId!;
  const c = () => S.resultCollection(id)!;
  assert.equal(c().frames.filter(f => f.image).length, 1);
  assert.equal(c().frames.find(f => f.status === "submitted")?.image, undefined);
  const pause = e.pause("/api/collections/" + id);
  second.resolve();
  await until(() => e.seen.submit === 3 && e.runner.state.currentFrame === 3);
  const pending = e.tick();
  await pause.captured.promise;
  await S.chooseBest(c(), 1, 1);
  await S.toggleVerdict(c(), 1, 1, "like");
  S.imageNotes[id + "/1-1"] = "draft";
  pause.release.resolve();
  await pending;
  assert.equal(c().doneFrames, 2);
  assert.equal(c().imageFeedback["1-1"].verdict, "like");
  assert.equal(c().selections["1"], 1);
  assert.ok(c().export.ready);
  assert.equal(S.imageNotes[id + "/1-1"], "draft");
  await S.persistImageNote(c(), 1, 1);
  S.go("settings", null, false);
  e.disconnect(true);
  await S.refreshStatus();
  assert.equal(S.app.connection, "lost");
  assert.equal(S.run.value?.done, 2);
  third.resolve();
  await until(() => !e.runner.active);
  e.disconnect(false);
  await e.tick();
  assert.equal(S.ui.view, "settings");
  assert.equal(S.app.connection, "ok");
  assert.equal(c().doneFrames, 4);
  assert.equal(c().imageFeedback["1-1"].note, "draft");
  assert.ok(c().export.ready);
  assert.equal(e.seen.submit, 4);
  assert.equal(e.calls.filter(u => u.includes("autopilot/start")).length, 1);
});

test("48 images: no repeated history or full index reads, including 300 stationary polls", async t => {
  const first = deferred();
  const e = await setup(t, { beforeImage: async n => { if (n === 1) await first.promise; } });
  t.after(() => first.resolve());
  for (let i = 0; i < 350; i++) {
    const dir = join(e.fx.collectionsDir, "old-" + i);
    await mkdir(dir);
    await writeFile(join(dir, "collection.json"), JSON.stringify({
      title: "Test", createdAt: "2001-01-01T00:00:00Z", status: "done", frameCount: 1, frames: [],
    }));
  }
  S.ui.library.expanded = true;
  await S.loadCollections();
  assert.equal(S.app.collections.length, 360);
  Object.assign(S.form, { collections: 3, frames: 4, variations: 4 });
  assert.ok(await S.startGeneration());
  await until(() => e.seen.submit === 1 && !!e.runner.state.currentFrame);
  await e.tick();
  assert.equal(S.run.value?.titles?.length, 3);
  const boundary = e.calls.length;
  for (let i = 0; i < 300; i++) await e.tick();
  assert.deepEqual(e.calls.slice(boundary), Array(300).fill("/api/status"));
  assert.equal(e.calls.filter(u => u.includes("limit=all")).length, 1);
  first.resolve();
  await until(() => !e.runner.active);
  await e.tick();
  assert.equal(S.run.value?.done, 48);
  assert.equal(S.run.value?.finished.length, 3);
  for (const id of e.runner.state.finished) {
    const c = S.resultCollection(id)!;
    assert.equal(c.status, "done");
    assert.equal(new Set(c.frames.map(f => f.image)).size, 16);
  }
  assert.equal(e.calls.filter(u => u.startsWith("/api/collections?")).length, 1);
  assert.equal(e.calls.filter(u => u.startsWith("/api/runs")).length, 2);
  assert.equal(e.calls.filter(u => u.startsWith("/api/collections/")).length, 4);
  assert.equal(e.seen.plan.length, 1);
  assert.equal(e.seen.submit, 48);
  await until(() => S.app.runs.some(h => h.id === e.runner.state.runId && h.status === "completed"));
  const h = S.app.runs.find(x => x.id === e.runner.state.runId)!;
  assert.ok(h.finishedAt);
  assert.equal(historyCount(h), 48);
  assert.equal(h.results?.filter(c => c.preview).length, 3);
});

for (const during of ["planning", "generating"]) {
  test("cancel during " + during + " stops at the next submission boundary", async t => {
    const gate = deferred();
    const e = await setup(t, during === "planning" ? { beforePlan: () => gate.promise } : { beforeImage: () => gate.promise });
    t.after(() => gate.resolve());
    assert.ok(await S.startGeneration());
    await until(() => during === "planning" ? e.seen.plan.length === 1 : e.seen.submit === 1);
    await e.tick();
    await Promise.all([S.cancelGeneration(), S.cancelGeneration()]);
    assert.match(stage(S.run.value!), /Останавливаем/);
    gate.resolve();
    await until(() => !e.runner.active);
    await e.tick();
    assert.equal(stage(S.run.value!), "Отменено");
    assert.equal(e.calls.filter(u => u.includes("autopilot/cancel")).length, 1);
    assert.equal(e.seen.submit, during === "planning" ? 0 : 1);
    await until(() => S.app.runs.some(h => h.id === e.runner.state.runId && h.errorCode === "RUN_CANCELLED"));
    const h = S.app.runs.find(h => h.id === e.runner.state.runId)!;
    assert.equal(historyCount(h), e.seen.submit);
  });
}

test("distinguish planning and execution failures, keep finished images, no automatic retry", async t => {
  const behaviour: FakeBehaviour = { planError: new CodexError("Codex exited with code 1: test") };
  const e = await setup(t, behaviour);
  assert.ok(await S.startGeneration());
  await until(() => !e.runner.active);
  await e.tick();
  assert.ok(failedBeforeImages(S.run.value));
  assert.equal(stage(S.run.value!), "Ошибка планирования Codex");
  assert.equal(e.seen.submit, 0);
  delete behaviour.planError;
  behaviour.beforeImage = async n => { if (n === 2) throw new Error("ComfyUI execution error"); };
  assert.ok(await S.startGeneration());
  await until(() => !e.runner.active);
  await e.tick();
  assert.ok(!failedBeforeImages(S.run.value));
  assert.equal(stage(S.run.value!), "Ошибка генерации");
  assert.equal(e.seen.submit, 2);
  const c = S.resultCollection(e.runner.state.collectionId!)!;
  assert.deepEqual(c.frames.map(f => f.status), ["done", "failed", "pending", "pending"]);
  assert.ok(c.frames[0].image);
  assert.equal(e.seen.plan.length, 2);
});

test("live thumbnails never fall back to a malformed original", async t => {
  const e = await setup(t, {});
  const id = "2026-11-09-greenhouse";
  await writeFile(join(e.fx.collectionsDir, id, "scene-01.png"), "truncated png");
  const res = await e.app.inject({ url: "/api/collections/" + id + "/thumbs/scene-01.png?preview=1", headers: H });
  assert.equal(res.statusCode, 422);
  assert.equal(res.headers["cache-control"], "no-store");
  assert.doesNotMatch(res.body, /truncated png/);
});

test("elapsed time uses recorded timestamps only, including legacy history and long runs", () => {
  const start = "2026-01-01T00:00:00Z";
  assert.equal(elapsed(start), "—");
  assert.equal(elapsed(start, "invalid"), "—");
  assert.equal(elapsed(start, "2026-01-01T01:02:03Z"), "01:02:03");
});
