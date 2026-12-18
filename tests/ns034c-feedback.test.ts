import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { deferred, H, reliabilityEnv, until } from "./fixtures/reliability.ts";
import * as S from "../web/src/store.ts";

// Only this tab uses fetch. The second tab and the final read go straight to the
// in-process API over a new temporary directory, bypassing Vue and its draft cache.
async function setup(t: TestContext, id: string) {
  const env = await reliabilityEnv(t);
  await env.make(id);
  await env.make("other");
  const path = "/api/collections/" + id;
  const imagePath = path + "/frames/1/variants/1/feedback";
  const writes: string[] = [];
  const started = deferred(), release = deferred();
  let hold = false;
  const failures = new Set<number>();
  const original = globalThis.fetch;
  globalThis.fetch = async (target, init) => {
    const url = String(target);
    if (init?.method === "PUT") {
      const n = writes.push(url);
      if (hold) {
        hold = false;
        started.resolve();
        await release.promise;
      }
      if (failures.has(n)) return Response.json({ code: "INVALID_REQUEST", error: "simulated" }, { status: 500 });
    }
    const result = await env.app.inject({ method: init?.method === "PUT" ? "PUT" : "GET", url,
      headers: { ...H, "content-type": "application/json" }, payload: init?.body as string });
    return new Response(result.body, { status: result.statusCode });
  };
  t.after(() => { release.resolve(); globalThis.fetch = original; });
  Object.assign(S.app, { collections: [], extra: null });
  Object.assign(S.ui, { view: "library", openCollection: null });
  await S.loadCollections();
  const current = () => S.app.collections.find(c => c.id === id)!;
  const navigate = async (to: string | null) => {
    S.go("library", to, false);
    await S.loadCollections();
  };
  const change = async (body: object, url = path + "/feedback") => {
    const res = await env.put(url, body);
    assert.equal(res.statusCode, 200);
  };
  return { c: current(), current, navigate, change, imagePath, writes, failures,
    pause: () => { hold = true; }, started: started.promise, release: () => release.resolve(),
    read: () => env.get(path), other: () => env.get("/api/collections/other") };
}

test("collection: A then empty while saving, blur + close and rapid navigation", async t => {
  const e = await setup(t, "clear");
  const d = S.draftOf(e.c);
  assert.equal(d.note, "");
  e.pause();
  d.note = "A";
  S.saveNote(e.c);
  await e.started;
  d.note = "";
  S.saveNote(e.c);
  S.saveNote(e.c);
  await e.navigate("other");
  e.release();
  await until(() => !d.saving);
  await e.navigate(e.c.id);
  assert.equal((await e.read()).feedback, null);
  assert.equal((await e.other()).feedback, null);
  assert.equal(S.draftOf(e.current()).note, "");
  assert.equal(e.writes.length, 2);
});

test("collection: undo rating and tag while the initial rating is pending", async t => {
  const e = await setup(t, "undo");
  e.pause();
  S.rate(e.c, 5);
  await e.started;
  S.toggleTag(e.c, "great_outfit");
  S.rate(e.c, 5);
  S.toggleTag(e.c, "great_outfit");
  e.release();
  await until(() => !S.draftOf(e.c).saving);
  assert.equal((await e.read()).feedback, null);
  assert.equal(e.writes.length, 2);
});

test("collection: a newer rating, tags and note survive failure of an older write", async t => {
  const e = await setup(t, "newer");
  e.failures.add(1);
  e.pause();
  S.rate(e.c, 2);
  await e.started;
  S.rate(e.c, 5);
  S.toggleTag(e.c, "great_outfit");
  S.draftOf(e.c).note = "new";
  S.saveNote(e.c);
  e.release();
  await until(() => !S.draftOf(e.c).saving);
  const saved = (await e.read()).feedback;
  assert.equal(saved?.rating, 5);
  assert.deepEqual(saved.tags, ["great_outfit"]);
  assert.equal(saved.note, "new");
  assert.equal(S.draftOf(e.c).error, "");
  assert.equal(e.writes.length, 2);
});

test("collection: reopening adopts external changes, including deletion, without overwriting local edits", async t => {
  const e = await setup(t, "reopen");
  const d = S.draftOf(e.c);
  await e.navigate("other");
  await e.change({ rating: 4, tags: ["great_outfit"], note: "external" });
  await e.navigate(e.c.id);
  assert.equal(S.draftOf(e.current()).note, "external");
  assert.equal(d.rating, 4);
  assert.deepEqual(d.tags, ["great_outfit"]);
  d.note = "";
  await e.change({ note: "second", rating: 5 });
  await S.loadCollections();
  assert.equal(d.note, "");
  assert.equal(d.rating, 5);
  assert.deepEqual(d.tags, []);
  S.saveNote(e.current());
  await until(() => !d.saving);
  assert.equal((await e.read()).feedback.note, "");
  await e.change({});
  await S.loadCollections();
  assert.equal(S.draftOf(e.current()).rating, null);
});

test("collection: failed save retains local text and accepts the other tab's new rating", async t => {
  const e = await setup(t, "failure");
  const d = S.draftOf(e.c);
  e.failures.add(1);
  d.note = "unsaved";
  await S.persistFeedback(e.c);
  assert.ok(d.error);
  await e.navigate("other");
  await e.change({ rating: 3, note: "other tab" });
  await e.navigate(e.c.id);
  assert.equal(S.draftOf(e.current()).note, "unsaved");
  assert.equal(d.rating, 3);
  assert.equal(e.writes.length, 1);
  S.saveNote(e.current());
  await until(() => !d.saving);
  assert.equal((await e.read()).feedback.note, "unsaved");
  assert.equal((await e.read()).feedback.rating, 3);
});

test("image: clear an in-flight note, switch collection and preserve the last verdict and tags", async t => {
  const e = await setup(t, "image");
  await e.change({ verdict: "like" }, e.imagePath);
  await S.loadCollections();
  const key = e.c.id + "/1-1";
  e.pause();
  S.imageNotes[key] = "A";
  const a = S.persistImageNote(e.current(), 1, 1);
  await e.started;
  S.imageNotes[key] = "";
  const clear = S.persistImageNote(e.current(), 1, 1);
  const dislike = S.toggleVerdict(e.current(), 1, 1, "dislike");
  const tag = S.toggleImageTag(e.current(), 1, 1, "face");
  await e.navigate("other");
  e.release();
  await Promise.all([a, clear, dislike, tag]);
  const saved = (await e.read()).imageFeedback["1-1"];
  assert.equal(saved.note ?? "", "");
  assert.equal(saved.verdict, "dislike");
  assert.deepEqual(saved.tags, ["face"]);
  assert.deepEqual((await e.other()).imageFeedback, {});
  assert.equal(S.imageNotes[key], undefined);
});

test("image: quick tag toggles and clearing the verdict keep click order", async t => {
  const e = await setup(t, "unlike");
  e.pause();
  const like = S.toggleVerdict(e.c, 1, 1, "like");
  await e.started;
  const add = S.toggleImageTag(e.c, 1, 1, "great_outfit");
  const remove = S.toggleImageTag(e.c, 1, 1, "great_outfit");
  e.release();
  await Promise.all([like, add, remove]);
  assert.deepEqual((await e.read()).imageFeedback["1-1"].tags, []);
  await S.toggleVerdict(e.c, 1, 1, "like");
  assert.deepEqual((await e.read()).imageFeedback, {});
});

test("image: failed clearing keeps an empty local draft across navigation for retry", async t => {
  const e = await setup(t, "retry");
  await e.change({ verdict: "like" }, e.imagePath);
  await S.loadCollections();
  const key = e.c.id + "/1-1";
  e.failures.add(2);
  e.pause();
  S.imageNotes[key] = "A";
  const save = S.persistImageNote(e.current(), 1, 1);
  await e.started;
  S.imageNotes[key] = "";
  e.release();
  await save;
  assert.ok(S.imageFbError[e.c.id]);
  assert.equal((await e.read()).imageFeedback["1-1"].note, "A");
  await e.navigate("other");
  await e.navigate(e.c.id);
  assert.equal(S.imageNotes[key], "");
  await S.persistImageNote(e.current(), 1, 1);
  assert.equal((await e.read()).imageFeedback["1-1"].note ?? "", "");
  assert.equal(S.imageNotes[key], undefined);
  assert.equal(S.imageFbError[e.c.id], undefined);
});

test("image: a reverted edit follows the other tab, an unsaved edit stays local", async t => {
  const e = await setup(t, "reverted");
  const key = e.c.id + "/1-1";
  await e.change({ verdict: "like", note: "first" }, e.imagePath);
  await S.loadCollections();
  S.imageNotes[key] = "changed";
  S.imageNotes[key] = "first";
  await e.change({ note: "second" }, e.imagePath);
  await S.loadCollections();
  assert.equal(S.imageNotes[key] ?? e.current().imageFeedback["1-1"].note, "second");
  await S.persistImageNote(e.current(), 1, 1);
  assert.equal(e.writes.length, 0);
  S.imageNotes[key] = "local";
  await e.change({ note: "third" }, e.imagePath);
  await S.loadCollections();
  assert.equal(S.imageNotes[key], "local");
  assert.equal(e.current().imageFeedback["1-1"].note, "third");
});

test("image: closing a panel after another tab removes the verdict cannot discard an unsaved note", async t => {
  const e = await setup(t, "removed");
  await e.change({ verdict: "like" }, e.imagePath);
  await S.loadCollections();
  const key = e.c.id + "/1-1";
  S.imageNotes[key] = "unsaved";
  await e.change({ verdict: null }, e.imagePath);
  await S.loadCollections();
  await S.persistImageNote(e.current(), 1, 1);
  assert.equal(S.imageNotes[key], "unsaved");
  assert.deepEqual((await e.read()).imageFeedback, {});
});
