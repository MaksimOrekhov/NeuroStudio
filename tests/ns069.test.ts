import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import Fastify from "fastify";
import { draftRoutes } from "../server/drafts.ts";
import { capabilities, repository } from "../server/publishing.ts";
import { authorize, hash, type Job, type Evidence } from "../server/publication.ts";
import { validateEvidence } from "../server/releaseEvidence.ts";
import { Reviews, fingerprint, projection } from "../server/releaseReview.ts";
import { verifyContract } from "../server/releaseAnalysis.ts";
import { instructions, validateThemeField, validateValue, type Vision } from "../server/releaseVision.ts";
import { effective, themeList, type Catalog } from "../src/releaseMetadata.ts";
import { issues, type Review } from "../src/releaseReview.ts";
import type { ReleaseDraft } from "../src/releaseDraft.ts";

// Snapshot of Mobile capabilities on 223a96c. Runtime dictionaries come only from the site.
const raw = readFileSync(new URL("./fixtures/ns069-capabilities.json", import.meta.url), "utf8");
const catalog = capabilities(raw) as unknown as Catalog;
const legacy = {
  ...catalog,
  themes: ["Myth", "Celestial"],
  themeDescriptions: undefined,
  collectionThemes: undefined,
};
const recommendation = (primary: string, ...additional: string[]) => ({
  primary,
  additional,
  reason: "The same motifs recur across the series.",
  confidence: "high",
  review: false,
});

test("NS-069 instructions carry all definitions and allow new categories without a code change", () => {
  assert.equal(catalog.themes.length, 12);
  const c = structuredClone(catalog);
  c.themes.push("Future");
  c.themeDescriptions!.Future = "New artistic movement.";
  const { schema, prompt } = instructions(7, c, { single: false, field: "theme", overview: 12 });
  for (const name of c.themes) {
    assert(prompt.includes(c.themeDescriptions![name]));
    assert(JSON.stringify(schema).includes('"' + name + '"'));
  }
  assert.match(prompt, /contact sheet of all 12/);
  assert.match(prompt, /Orbit/);
  assert(!prompt.includes("In the Round"));
  assert.deepEqual(schema.required, ["theme"]);
  assert.equal(validateValue("theme", "Future", c), "Future");
  for (const patch of [
    { themeDescriptions: {} },
    { collectionThemes: { ...c.collectionThemes, field: "work" } },
    { collectionThemes: { ...c.collectionThemes, legacy: { Myth: "Missing" } } },
  ])
    assert.throws(() => capabilities(JSON.stringify({ version: 1, ok: true, data: { ...c, ...patch } })));
});

const examples = [
  ["In the Round", "Fashion"],
  ["Forest princesses", "Fantasy", "Royalty", "Nature"],
  ["Greek goddesses", "Mythology", "Fantasy"],
  ["Gothic queens", "Gothic", "Royalty"],
  ["Orbital warriors", "Sci-Fi", "Warriors", "Celestial"],
  ["Neon streets", "Cyberpunk", "Urban", "Sci-Fi"],
  ["Christmas", "Seasonal", "Fashion"],
  ["Threads of Light", "Celestial"],
];
for (const [name, first, ...more] of examples)
  test("NS-069 mocked recommendation · " + name, () => {
    const { vision, advice } = validateThemeField({ theme: recommendation(first, ...more) }, catalog);
    assert.deepEqual(themeList(vision), [first, ...more]);
    assert.equal(advice?.review, false);
  });

test("NS-069 reject invalid choices, duplicate primary and malformed recommendations", () => {
  for (const value of [[], null, {}, ["Myth"], ["Unknown"], ["Fantasy", "Fantasy"], ["Fantasy", 3], "fashion"])
    assert.throws(() => validateValue("theme", value, catalog));
  for (const patch of [
    { additional: ["Fantasy"] },
    { primary: "Myth" },
    { additional: ["Nature", "Nature"] },
    { additional: ["Missing"] },
    { review: 0 },
    { confidence: 1 },
    { reason: "" },
    { additional: "Nature" },
    { extra: true },
  ])
    assert.throws(() => validateThemeField({ theme: { ...recommendation("Fantasy"), ...patch } }, catalog));
  assert.equal(validateThemeField({ theme: "Myth" }, legacy).vision, "Myth");
  assert.throws(() => validateValue("theme", ["Myth", "Celestial"], legacy), /одну тему/);
});

class Preview extends Reviews {
  override async reachable() {
    return true;
  }
  override async current() {
    return true;
  }
  override async prepare(d: ReleaseDraft) {
    const release = projection(d);
    const review = {
      entry: { release },
      base: d.metadata!.contract!.sha,
      reviewId: hash(JSON.stringify(release)),
      preview: { expiresAt: new Date(Date.now() + 60000).toISOString() },
    } as unknown as Review;
    this.sessions.set(d.draftId, {
      review,
      content: fingerprint(d),
      identity: "{}",
      revision: d.revision,
      stop() {},
    });
    return { review, identity: "{}" };
  }
}

async function fixture(t: TestContext, c = catalog) {
  const root = await mkdtemp(join(tmpdir(), "ns069-"));
  const dir = join(root, "collections"),
    folder = join(dir, "sample");
  await mkdir(folder, { recursive: true });
  const settings = async (data: Catalog, sha = "a".repeat(40)) =>
    writeFile(join(root, "settings.json"), JSON.stringify({ last: { sha, data } }));
  await settings(c);
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );
  await writeFile(join(folder, "scene-01.png"), png);
  await writeFile(
    join(folder, "collection.json"),
    JSON.stringify({
      title: "Private input",
      status: "done",
      releasePrivacy: "public",
      frameCount: 1,
      frames: [{ frame: 1, status: "done", png: "scene-01.png" }],
    }),
  );
  const calls: string[] = [];
  const point = { x: 0.5, y: 0.5 };
  const vision: Vision = async (images, c, _signal, scope) => {
    assert.equal(images.length, 1);
    calls.push(scope.field);
    const theme = c.collectionThemes
      ? { ...recommendation("Fantasy", "Royalty", "Nature"), confidence: "low" }
      : "Myth";
    const json = scope.field
      ? { theme }
      : {
          title: "Glass",
          description: "A forest scene.",
          theme,
          cover: 1,
          works: [
            {
              id: 1,
              title: "Leaves",
              alt: "A silver tree.",
              tags: ["forest"],
              hair: "Silver",
              light: "Soft",
              portrait: point,
              landscape: point,
              subject: point,
              center: point,
              faces: 1,
              uncertain: false,
              cropRisk: false,
            },
          ],
        };
    return { json, tokens: null };
  };
  const start = () => {
    const app = Fastify();
    draftRoutes(app, dir, join(root, "batches"), root, vision, new Preview());
    return app;
  };
  let app = start(),
    draft: ReleaseDraft;
  t.after(async () => {
    await app.close();
    await rm(root, { recursive: true, force: true });
  });
  const edit = async (action: string, fields: object = {}) => {
    const ref =
      action === "create"
        ? { collectionId: "sample" }
        : action === "open"
          ? { draftId: draft.draftId }
          : { draftId: draft.draftId, revision: draft.revision };
    const r = await app.inject({
      method: "POST",
      url: "/api/drafts",
      headers: { host: "localhost", origin: "http://localhost" },
      payload: { action, ...ref, ...fields },
    });
    assert.equal(r.statusCode, 200, r.body);
    return (draft = r.json().draft);
  };
  await edit("create");
  await edit("local");
  return {
    calls,
    settings,
    root,
    edit,
    analyze: (field = "") => edit("vision", { target: 0, field, refresh: true, consent: "selected" }),
    theme: (value: unknown, operation = "set") => edit("metadata", { target: 0, field: "theme", operation, value }),
    restart: async () => {
      await app.close();
      app = start();
      return edit("open");
    },
  };
}

test("NS-069 author wins across refresh, bulk acceptance, restart and explicit return to Vision", async (t) => {
  const f = await fixture(t);
  const initial = await f.analyze();
  assert.equal(initial.metadata!.fields.theme.advice?.review, true);
  assert.deepEqual(projection(initial).themes, ["Fantasy", "Royalty", "Nature"]);
  await f.theme(["Nature", "Fantasy"]);
  await f.analyze("theme");
  await f.analyze();
  await f.edit("accept", { target: 0 });
  const saved = await f.restart();
  assert.deepEqual(f.calls, ["", "theme", ""]);
  assert.deepEqual(projection(saved).themes, ["Nature", "Fantasy"]);
  assert.equal(projection(saved).theme, "Nature");
  assert.deepEqual(saved.metadata!.fields.theme.vision, ["Fantasy", "Royalty", "Nature"]);
  const accepted = await f.theme(null, "accept");
  assert.deepEqual(projection(accepted).themes, ["Fantasy", "Royalty", "Nature"]);
  const single = projection(await f.theme(["Nature"]));
  assert(!Object.hasOwn(single, "themes"));
  const restored = await f.theme(null);
  assert.equal(restored.metadata!.fields.theme.manual, undefined);
  assert.deepEqual(projection(restored).themes, ["Fantasy", "Royalty", "Nature"]);
  assert(!JSON.stringify(single).includes("confidence"));
  assert(single.works.every((w) => !("themes" in w) && !("theme" in w)));
});

test("NS-069 Myth migrates only in a prepared copy, downgrade never drops secondary keys", async (t) => {
  const f = await fixture(t, legacy);
  await f.analyze();
  const old = await f.theme("Myth");
  assert.equal(projection(old).theme, "Myth");
  await f.settings(catalog, "b".repeat(40));
  await assert.rejects(verifyContract(old.metadata!, f.root), /изменился/);
  const d = await f.edit("local");
  assert.equal(d.metadata!.fields.theme.manual, "Mythology");
  assert.equal(projection(old).theme, "Myth");
  await f.theme(["Celestial", "Nature"]);
  await f.settings(legacy);
  const incompatible = await f.edit("local");
  assert.deepEqual(effective(incompatible.metadata!.fields.theme), ["Celestial", "Nature"]);
  assert(issues(incompatible).some((i) => i.message.includes("одну тему")));
  assert.throws(() => projection(incompatible));
  const refreshed = await f.analyze();
  assert.throws(() => projection(refreshed));
  const check = await f.edit("accept", { target: 0 });
  assert.deepEqual(check.metadata!.fields.theme.manual, ["Celestial", "Nature"]);
  await f.theme("Celestial");
  assert.equal((await f.restart()).metadata!.fields.theme.manual, "Celestial");
});

test("NS-069 approval binds primary, membership, order and capabilities even at identical SHA", async (t) => {
  const f = await fixture(t);
  await f.analyze();
  const d = structuredClone(await f.edit("accept", { target: 0 }));
  const approval = {
    mode: "manual" as const,
    assignmentHash: hash("data"),
    repository,
    reviewId: "id",
    base: "a".repeat(40),
    content: fingerprint(d),
    at: d.createdAt,
    publicOnly: true as const,
    rights: true as const,
    revision: d.revision,
  };
  d.approval = approval;
  d.revision++;
  const job = { approval, draftId: d.draftId, mode: "manual", assignment: "data" } as Job;
  authorize(job, d, "data");
  for (const next of [
    ["Nature", "Fantasy", "Royalty"],
    ["Fantasy", "Nature", "Royalty"],
    ["Fantasy", "Royalty"],
    ["Fantasy", "Royalty", "Nature", "Urban"],
  ]) {
    const changed = structuredClone(d);
    changed.metadata!.fields.theme.manual = next;
    assert.throws(() => authorize(job, changed, "data"), /Подтверждение/);
  }
  for (const updated of [
    { ...catalog, themeDescriptions: { ...catalog.themeDescriptions, Fantasy: "Changed" } },
    { ...catalog, collectionThemes: { ...catalog.collectionThemes!, primaryFirst: false } },
    legacy,
  ]) {
    await f.settings(updated);
    await assert.rejects(verifyContract(d.metadata!, f.root), /изменился/);
  }
  await writeFile(
    join(f.root, "settings.json"),
    JSON.stringify({ last: { data: { ...catalog, collectionThemes: {} } } }),
  );
  await assert.rejects(verifyContract(d.metadata!, f.root), /изменился/);
  await f.settings(catalog, "c".repeat(40));
  assert.deepEqual(projection(await f.edit("local")).themes, ["Fantasy", "Royalty", "Nature"]);
});

test("NS-069 confirmed draft needs fresh review after reorder or incompatible dictionary", async (t) => {
  const f = await fixture(t);
  await f.analyze();
  await f.edit("accept", { target: 0 });
  const approve = async () => {
    const d = await f.edit("review");
    return f.edit("approve", { rights: true, publicOnly: true, reviewId: hash(JSON.stringify(projection(d))) });
  };
  const old = await approve();
  assert(old.approval);
  const reopened = await f.restart();
  assert.deepEqual(reopened.approval, old.approval);
  const changed = await f.theme(["Fantasy", "Nature", "Royalty"]);
  assert.equal(changed.approval, null);
  const confirmed = await approve();
  assert(confirmed.approval);
  assert.notEqual(confirmed.approval.reviewId, old.approval.reviewId);
  await f.settings(legacy);
  const stale = await f.restart();
  assert.equal(stale.approval, null);
  assert.deepEqual(stale.metadata!.fields.theme.manual, ["Fantasy", "Nature", "Royalty"]);
});

test("NS-069 historical single-theme proof stays byte-identical", () => {
  const roles = ["thumb", "preview", "download"];
  const assets = roles.map((k) => ({ url: "./releases/old/" + k + ".webp", bytes: 3, sha256: hash("abc") }));
  const proof = {
    entry: {
      release: { id: "old", cover: 1, members: [1], theme: "Myth" },
      works: [{ id: 1, slug: "old-art", variants: Object.fromEntries(roles.map((k, i) => [k, assets[i]])) }],
    },
    routes: ["#/collections/old", "#/wallpapers?art=old-art"],
    assets,
  } as unknown as Evidence;
  const before = JSON.stringify(proof);
  validateEvidence(proof);
  assert.equal(JSON.stringify(proof), before);
});
