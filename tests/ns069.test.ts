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
import { effective, origin, themeList, type Catalog } from "../src/releaseMetadata.ts";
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
  let replacement: ReturnType<typeof recommendation> | undefined;
  const point = { x: 0.5, y: 0.5 };
  const vision: Vision = async (images, c, _signal, scope) => {
    assert.equal(images.length, 1);
    calls.push(scope.field);
    const theme = c.collectionThemes
      ? (replacement ?? { ...recommendation("Fantasy", "Royalty", "Nature"), confidence: "low" })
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
    nextTheme: (value: ReturnType<typeof recommendation>) => {
      replacement = value;
    },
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

const themeOf = (draft: ReleaseDraft) => draft.metadata!.fields.theme;
const revised = () => ({
  ...catalog,
  themeDescriptions: { ...catalog.themeDescriptions, Fantasy: "Updated wording." },
});
const without = (name: string) => ({
  ...catalog,
  themes: catalog.themes.filter((k) => k !== name),
  themeDescriptions: Object.fromEntries(Object.entries(catalog.themeDescriptions!).filter(([k]) => k !== name)),
});

for (const [change, next] of [
  ["description only", revised()],
  [
    "new category",
    {
      ...catalog,
      themes: [...catalog.themes, "Future"],
      themeDescriptions: { ...catalog.themeDescriptions, Future: "New category." },
    },
  ],
  ["unrelated removal", without("Fashion")],
  ["available order", { ...catalog, themes: [...catalog.themes].reverse() }],
  ["SHA only", catalog],
  ["other traits", { ...catalog, hair: [...catalog.hair, "Turquoise"] }],
] satisfies [string, Catalog][])
  test("NS-069 R2 preserves low confidence and provenance · " + change, async (t) => {
    const f = await fixture(t);
    const old = themeOf(await f.analyze());
    assert.equal(old.advice?.confidence, "low");
    assert.equal(old.advice.review, true);
    await f.settings(next, change === "SHA only" ? "b".repeat(40) : undefined);
    await f.edit("local");
    const field = themeOf(await f.restart());
    assert.equal(origin(field), "vision");
    assert.deepEqual(field, old);
    assert.deepEqual(f.calls, [""]);
  });

for (const [change, next] of [
  ["removed primary", without("Fantasy")],
  ["removed secondary", without("Royalty")],
  ["legacy CLI", legacy],
] as const)
  test("NS-069 R2 invalidates incompatible recommendation · " + change, async (t) => {
    const f = await fixture(t);
    await f.analyze();
    await f.settings(next);
    await f.edit("local");
    const d = await f.restart();
    const field = themeOf(d);
    assert.equal(effective(field), undefined);
    assert.equal(field.advice, undefined);
    assert.equal(field.suggestion, undefined);
    assert.equal(field.staleVision, true);
    assert(issues(d).some((i) => i.field === "theme"));
    assert.throws(() => projection(d));
    assert.deepEqual(f.calls, [""]);
    if (next === legacy) {
      const fresh = themeOf(await f.analyze("theme"));
      assert.equal(fresh.vision, "Myth");
      assert(!fresh.staleVision);
    }
  });

test("NS-069 R2 + NS-110 R1 rejection preserves current Vision themes without exposing local fallback", async (t) => {
  const f = await fixture(t);
  await f.analyze();
  await f.settings(revised());
  await f.edit("local");
  const current = themeOf(await f.restart());
  f.nextTheme(recommendation("Fashion"));
  await f.analyze("theme");
  await f.theme(null, "reject");
  const rejected = themeOf(await f.restart());
  assert.deepEqual(rejected, current);
  assert.equal(rejected.local, undefined);
  assert.deepEqual(effective(rejected), current.vision);
});

test("NS-069 R2 manual selection and active advice migrate independently", async (t) => {
  const f = await fixture(t);
  const initial = themeOf(await f.analyze());
  const manual = ["Nature", "Fashion"];
  await f.theme(manual);
  await f.settings(revised());
  const updated = themeOf(await f.edit("local"));
  assert.deepEqual(updated, { ...initial, manual });
  await f.settings(without("Royalty"));
  await f.edit("local");
  const saved = themeOf(await f.restart());
  assert.deepEqual(saved.manual, manual);
  assert.equal(saved.vision, undefined);
  assert.equal(saved.staleVision, true);
  await f.settings(without("Nature"));
  const broken = await f.edit("local");
  assert.deepEqual(themeOf(broken).manual, manual);
  assert(issues(broken).some((i) => i.field === "theme"));
  assert.throws(() => projection(broken));
  assert.deepEqual(f.calls, [""]);
});

for (const mode of ["individual", "bulk", "reject"])
  test("NS-069 R2 restore after " + mode + " and SQLite restart", async (t) => {
    const f = await fixture(t);
    const initial = themeOf(await f.analyze());
    await f.settings(revised());
    await f.edit("local");
    if (mode === "bulk") await f.edit("accept", { target: 0 });
    else await f.theme(null, mode === "reject" ? "reject" : "accept");
    await f.settings(catalog);
    await f.edit("local");
    const saved = themeOf(await f.restart());
    assert.equal(saved.vision, undefined);
    assert.deepEqual(saved.manual, mode === "reject" ? undefined : initial.vision);
    assert.deepEqual(saved.suggestion, initial.vision);
    assert.deepEqual(saved.advice, initial.advice);
    const restored = themeOf(await f.theme(null));
    assert.equal(origin(restored), "vision");
    assert.deepEqual(restored.vision, initial.vision);
    assert.deepEqual(restored.advice, initial.advice);
    assert.deepEqual(f.calls, [""]);
  });

test("NS-069 R2 migrate unaccepted Myth and reject it without a local fallback", async (t) => {
  const f = await fixture(t, legacy);
  const old = await f.analyze();
  await f.settings(catalog);
  await f.edit("local");
  assert.deepEqual(themeOf(await f.restart()), { vision: "Mythology" });
  assert.equal(effective(themeOf(await f.theme(null, "reject"))), undefined);
  assert.equal(themeOf(old).vision, "Myth");
  assert.deepEqual(f.calls, [""]);
});

test("NS-069 R2 incompatible prior suggestion cannot be returned after removal", async (t) => {
  const f = await fixture(t);
  await f.analyze();
  await f.theme(null, "reject");
  await f.settings(without("Royalty"));
  const d = await f.edit("local");
  assert.equal(themeOf(d).suggestion, undefined);
  assert.equal(themeOf(d).advice, undefined);
  assert.equal(themeOf(d).staleVision, true);
  assert.equal(effective(themeOf(await f.theme(null))), undefined);
});

test("NS-069 R2 old local-only draft requires a new decision even on unchanged SHA", async (t) => {
  const f = await fixture(t);
  const d = await f.analyze();
  d.metadata!.fields.theme = { local: ["Fantasy", "Royalty"] };
  const body = JSON.stringify(d);
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(join(f.root, "release-drafts.sqlite"));
  try {
    db.prepare("UPDATE drafts SET body=?,checksum=? WHERE id=?").run(body, hash(body), d.draftId);
  } finally {
    db.close();
  }
  const before = await f.restart();
  assert.throws(() => projection(before));
  const updated = themeOf(await f.edit("local"));
  assert.equal(effective(updated), undefined);
  assert.equal(updated.staleVision, true);
  await f.analyze();
  assert.equal(effective(themeOf(await f.theme(null, "reject"))), undefined);
  assert.deepEqual(f.calls, ["", ""]);
});

test("NS-069 R2 changing descriptions revokes consent without rewriting historical approval", async (t) => {
  const f = await fixture(t);
  await f.analyze();
  await f.edit("accept", { target: 0 });
  const d = await f.edit("review");
  const approved = await f.edit("approve", {
    rights: true,
    publicOnly: true,
    reviewId: hash(JSON.stringify(projection(d))),
  });
  const historical = JSON.stringify(approved);
  assert(approved.approval);
  await f.settings(revised());
  assert.equal((await f.restart()).approval, null);
  const fresh = await f.edit("local");
  assert.notEqual(fingerprint(fresh), approved.approval.content);
  assert.deepEqual(themeOf(fresh), themeOf(approved));
  assert.equal(JSON.stringify(approved), historical);
});

test("NS-069 R2 published draft, historical consent and proof stay byte-identical across refresh", async (t) => {
  const f = await fixture(t, legacy);
  await f.analyze();
  await f.edit("accept", { target: 0 });
  const d = await f.edit("review");
  const approved = await f.edit("approve", {
    rights: true,
    publicOnly: true,
    reviewId: hash(JSON.stringify(projection(d))),
  });
  const { DatabaseSync } = await import("node:sqlite");
  const { enqueue, jobs, save } = await import("../server/publication.ts");
  const db = new DatabaseSync(join(f.root, "release-drafts.sqlite"));
  try {
    db.exec("INSERT INTO publication_pause VALUES (1)");
    const approval = { ...approved.approval!, mode: "manual" as const, assignmentHash: hash("{}") };
    enqueue(db, { draftId: d.draftId, approval }, "{}", "Glass");
    const published = jobs(db)[0];
    published.stage = "live";
    published.proof = { entry: { release: { theme: "Myth" } } } as Evidence;
    save(db, published);
    const rows = () =>
      ["drafts", "publications", "publication_pause"].map((table) => db.prepare("SELECT * FROM " + table).all());
    const before = rows();
    await f.settings(catalog, "b".repeat(40));
    const locked = await f.restart();
    assert.deepEqual(locked.approval, approved.approval);
    assert.equal(themeOf(locked).manual, "Myth");
    assert.deepEqual(rows(), before);
  } finally {
    db.close();
  }
});
