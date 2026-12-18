import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { filterLibrary, scenesOf, finalOf } from "../web/src/lib.ts";
import { fit, gesture, transform } from "../web/src/zoom.ts";
import { createFakeApp, createFixture } from "./fixtures/uiFixture.ts";
import type { Collection } from "../web/src/api.ts";

const view = { width: 900, height: 1088 };
const image = { width: 1440, height: 2176 };
const origin = { x: 0, y: 0 };
const initial = { ...origin, scale: fit(view, image) };

test("viewer: fit, native size and cursor-centred zoom retain the same image point", () => {
  assert.equal(initial.scale, .5);
  assert.equal(fit(view, { width: 320, height: 480 }), 1);
  const p = { x: 80, y: -130 };
  const zoom = transform(view, image, initial, 1, p, p);
  assert.deepEqual(zoom, { x: -80, y: 130, scale: 1 });
  assert.equal((p.x - zoom.x) / zoom.scale, p.x / initial.scale);
  assert.deepEqual(transform(view, image, zoom, .01, p, p), initial);
});

test("viewer: pinch moves its centre, pan clamps to bounds and cannot drag a fitted image", () => {
  const from = gesture([{ x: -50, y: 0 }, { x: 50, y: 0 }]);
  const to = gesture([{ x: -80, y: 10 }, { x: 120, y: 10 }]);
  const z = transform(view, image, initial, initial.scale * to.distance / from.distance, from, to);
  assert.deepEqual(z, { x: 20, y: 10, scale: 1 });
  assert.deepEqual(transform(view, image, z, 1, origin, { x: -900, y: 900 }), { x: -270, y: 544, scale: 1 });
  assert.deepEqual(transform(view, image, initial, .5, origin, to), initial);
  assert.equal(transform(view, image, initial, 100, origin, to).scale, 8);
});

test("library: full index includes older formats, without changing numeric limits or export selection", async t => {
  const fx = await createFixture();
  const formats = ["free", "thematic", "same-heroine", "transformation"];
  for (let n = 0; n < 55; n++) {
    const dir = join(fx.collectionsDir, "extra-" + n);
    await mkdir(dir);
    await writeFile(join(dir, "collection.json"), JSON.stringify({
      title: "Test " + n, createdAt: new Date(1600000000000 + n * 1000).toISOString(),
      status: "done", frameCount: 1, frames: [], collectionFormat: formats[n % 4],
    }));
  }
  const { app } = await createFakeApp({ fx, port: 8798 });
  t.after(() => app.close());
  const get = async (limit: string): Promise<Collection[]> => (await app.inject({
    method: "GET", url: "/api/collections?limit=" + limit, headers: { host: "127.0.0.1:8798" },
  })).json();
  assert.equal((await get("500")).length, 50);
  const all = await get("all");
  assert.ok(all.length > 55);
  const oldest = filterLibrary(all, { filter: "all", query: " TEST ", sort: "oldest" });
  assert.deepEqual(oldest.slice(0, 4).map(c => c.collectionFormat), formats);
  const single = all.find(c => c.id.endsWith("ovation"))!;
  assert.ok(finalOf(single, scenesOf(single)[0])?.image);
  assert.equal(single.export.ready, false);
  assert.equal(filterLibrary(all, { filter: "done", query: "", sort: "newest" }).includes(single), false);
  assert.ok(filterLibrary(all, { filter: "issues", query: "", sort: "newest" }).some(c => c.status === "failed"));
  const rated = filterLibrary(all, { filter: "all", query: "", sort: "rating" });
  assert.ok(rated[0].feedback?.rating);
  assert.equal(rated.at(-1)?.feedback?.rating ?? null, null);
  const library = filterLibrary(all, { filter: "done", query: "БИБЛИОТЕКЕ", sort: "newest" })[0];
  assert.equal(library.titleRu, "Полдень в библиотеке");
  assert.equal(finalOf(library, scenesOf(library)[1])?.variant, 2);
});

test("review: failed quick ratings roll back, comments survive navigation and retry for the right variant", async () => {
  const S = await import("../web/src/store.ts");
  const c = { id: "series", feedback: { rating: 4, tags: ["great_outfit"], note: "" },
    imageFeedback: { "1-2": { verdict: "like", tags: [] } } } as unknown as Collection;
  S.app.collections = [c];
  let fail = true;
  let puts = 0;
  globalThis.fetch = async (url, opts) => {
    puts++;
    if (fail) return new Response(JSON.stringify({ code: "INVALID_REQUEST", error: "test" }), { status: 400 });
    assert.match(String(url), /frames\/1\/variants\/2\/feedback$/);
    const { note } = JSON.parse(String(opts?.body));
    return new Response(JSON.stringify({ feedback: { verdict: "like", tags: [], note } }));
  };
  Object.assign(S.draftOf(c), { rating: 1, tags: [], note: "unsaved" });
  await S.persistFeedback(c);
  assert.equal(S.draftOf(c).rating, 4);
  assert.equal(S.draftOf(c).note, "unsaved");
  assert.deepEqual(S.draftOf(c).tags, ["great_outfit"]);
  S.imageNotes["series/1-2"] = "draft";
  await S.persistImageNote(c, 1, 2);
  assert.ok(S.imageFbError[c.id]);
  assert.equal(S.imageNotes["series/1-2"], "draft");
  fail = false;
  await S.persistImageNote(c, 1, 1);
  await Promise.all([S.persistImageNote(c, 1, 2), S.persistImageNote(c, 1, 2)]);
  assert.equal(puts, 3);
  assert.equal(S.imageNotes["series/1-2"], undefined);
  assert.equal(S.app.collections[0].imageFeedback["1-2"].note, "draft");
});
