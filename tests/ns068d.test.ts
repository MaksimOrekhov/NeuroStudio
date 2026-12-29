import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, writeFile, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { DatabaseSync } from "node:sqlite";
import {
  desktopBlock,
  newChoice,
  frameKey,
  type DesktopDraft,
  type DesktopEdition,
} from "../src/desktopEdition.ts";
import { DesktopStore } from "../server/desktopExport.ts";
import {
  checkDraft,
  desktopSource,
  digest,
  prepareEdition,
  stripPrivateChunks,
} from "../server/desktopEdition.ts";
import { desktopDraftRoutes, desktopFingerprint } from "../server/desktopDrafts.ts";
import { initQueue } from "../server/publication.ts";

function draft(): DesktopDraft {
  const w = { ...newChoice("night", 1), title: "City", alt: "A city" };
  return { id: "", revision: 0, works: [w], title: "Landscapes", description: "local", cover: frameKey(w) };
}

test("NS-068D composition bounds, distinct frames, closed draft and cover", () => {
  const d = { ...draft(), id: randomUUID(), revision: 1 };
  checkDraft(d);
  const w = d.works[0];
  assert.throws(() => checkDraft({ ...d, works: [w, { ...w, manual: "other.png" }] }));
  checkDraft({ ...d, works: [w, { ...w, collection: "another" }] });
  assert.throws(() => checkDraft({ ...d, cover: "other:1" }));
  for (const change of [
    { method: "other" },
    { focus: { x: -1, y: 0 } },
    { protectedAreas: [{ x: 0, y: 0, width: 1, height: 2 }] },
    { palette: ["red"] },
    { prompt: "private" },
  ])
    assert.throws(() => checkDraft({ ...d, works: [{ ...w, ...change }] } as DesktopDraft));
});

test("NS-068D block text and EXIF, animation, trailing bytes and truncation", () => {
  // Inert chunk envelopes. Pixel decoding is exercised separately on the research originals.
  const signature = Buffer.from("89504e470d0a1a0a", "hex");
  function chunk(name: string, value = "") {
    const b = Buffer.alloc(12 + value.length);
    b.writeUInt32BE(value.length);
    b.write(name + value, 4);
    return b;
  }
  const image = chunk("IDAT", "opaque"),
    end = chunk("IEND");
  const input = Buffer.concat([
    signature,
    ...["tEXt", "iTXt", "zTXt", "eXIf", "iCCP"].map((k) => chunk(k, "private")),
    image,
    end,
  ]);
  assert.deepEqual(stripPrivateChunks(input), Buffer.concat([signature, image, end]));
  assert(input.includes("private"));
  for (const data of [
    input.subarray(0, -1),
    Buffer.concat([input, end]),
    Buffer.concat([signature, chunk("acTL"), end]),
  ])
    assert.throws(() => stripPrivateChunks(data));
});

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "ns068d-"));
  const dir = join(root, "collections"),
    folder = join(dir, "night"),
    batches = join(root, "batches");
  await mkdir(folder, { recursive: true });
  const files = ["scene-01-v01.png", "scene-01-v02.png"];
  const frames = files.map((png, i) => ({ frame: 1, variant: i + 1, status: "done", png }));
  const manifest = async (extra = {}) =>
    writeFile(
      join(folder, "collection.json"),
      JSON.stringify({
        frames,
        status: "done",
        frameCount: 1,
        releasePrivacy: "public",
        generation: { resolutionProfile: "desktop", contentMode: "scenery" },
        ...extra,
      }),
    );
  const best = async (n: number) => writeFile(join(folder, "selections.json"), JSON.stringify(n ? { 1: n } : {}));
  await manifest();
  for (const file of files) await writeFile(join(folder, file), file);
  let base = "a".repeat(40),
    media = "first";
  const store = new DesktopStore(dir);
  const server = () => {
    const app = Fastify();
    desktopDraftRoutes(
      app,
      store,
      batches,
      async (_, fn) => fn(new AbortController().signal),
      async () => base,
      async (_, __, d) => {
        const { file, privacy, variant } = await desktopSource(dir, batches, d.works[0]);
        const bytes = await readFile(join(folder, file));
        const edition = {
          version: 1,
          orientation: "desktop",
          works: [{ content: "scenery", downloads: { qhd: { sha256: media } } }],
        } as unknown as DesktopEdition;
        return {
          files: new Map([[file, bytes]]),
          edition,
          sources: [{ file, privacy, variant, cleaned: false, sha256: digest(bytes) }],
        };
      },
    );
    const post = async (action: string, d?: DesktopDraft, reviewId?: string, rights = true) =>
      app.inject({
        url: "/api/desktop-drafts",
        method: "POST",
        headers: { host: "localhost", origin: "http://localhost" },
        payload: { action, draft: d, reviewId, rights, publicOnly: rights },
      });
    return { app, post };
  };
  const { app, post } = server();
  t.after(async () => {
    await app.close();
    await rm(root, { recursive: true, force: true });
  });
  const d: DesktopDraft = (await post("save", draft())).json();
  assert.equal(d.revision, 1);
  return {
    root,
    store,
    batches,
    folder,
    post,
    app,
    d,
    server,
    files,
    manifest,
    best,
    change: () => (base = "b".repeat(40)),
    replace: () => (media = "second"),
  };
}

test("NS-068D rejects Mobile, custom plans, private orders and unsafe public text", async (t) => {
  const { manifest, folder, store, batches, post, d } = await fixture(t);
  for (const title of ["workflow details", "https://localhost", "C:/Users/owner", "ComfyUI secret", ""]) {
    await assert.rejects(
      prepareEdition(store, batches, { ...d, title }, new AbortController().signal),
      /английском/,
    );
  }
  await manifest({ generation: { resolutionProfile: "wallpaper" } });
  assert.equal((await post("save", d)).statusCode, 409);
  await manifest({ releasePrivacy: "private" });
  assert.equal((await post("save", d)).statusCode, 409);
  await manifest();
  await writeFile(join(folder, "prompt-plan.json"), JSON.stringify({ customCollection: true }));
  assert.equal((await post("save", d)).statusCode, 409);
});

test("NS-068D Best, explicit override and returning to automatic use current selections", async (t) => {
  const { store, batches, best, files, d } = await fixture(t);
  const selected = async () => desktopSource(store.dir, batches, d.works[0]);
  assert.equal((await selected()).file, files[0]);
  await best(2);
  assert.equal((await selected()).file, files[1]);
  d.works[0].manual = files[0];
  assert.equal((await selected()).file, files[0]);
  d.works[0].manual = "";
  assert.equal((await selected()).file, files[1]);
  await best(0);
  assert.equal((await selected()).file, files[0]);
});

test("NS-068D refuses a second copy from another collection before saving", async (t) => {
  const { folder, d, post, store } = await fixture(t);
  const { cp } = await import("node:fs/promises");
  await cp(folder, join(store.dir, "copy"), { recursive: true });
  d.works.push(newChoice("copy", 1));
  assert.match((await post("save", d)).json().error, /дважды/);
  assert.equal((await post("list")).json()[0].works.length, 1);
});

test("NS-068D persistent drafts, stale writes and restart without reusable review", async (t) => {
  const { app, post, server, d } = await fixture(t);
  const next = (await post("save", { ...d, title: "Next" })).json();
  assert.equal((await post("save", d)).statusCode, 409);
  const { reviewId } = (await post("review", next)).json();
  await app.close();
  const nextApp = server();
  try {
    assert.deepEqual((await nextApp.post("list")).json(), [next]);
    assert.equal((await nextApp.post("confirm", next, reviewId)).statusCode, 409);
    assert.equal((await nextApp.post("delete", next)).statusCode, 200);
    assert.deepEqual((await nextApp.post("list")).json(), []);
  } finally {
    await nextApp.app.close();
  }
});

for (const issue of ["main", "Best", "reviewId", "rights", "cache", "source", "revision", "text"]) {
  test("NS-068D refuses stale confirmation: " + issue, async (t) => {
    const f = await fixture(t);
    const { d, post } = f;
    const { reviewId } = (await post("review", d)).json();
    assert(reviewId);
    if (issue === "main") f.change();
    if (issue === "Best") await f.best(2);
    if (issue === "cache") f.replace();
    if (issue === "source") await writeFile(join(f.folder, f.files[0]), "changed");
    if (issue === "revision") await post("save", d);
    if (issue === "text") d.works[0].alt = "Updated";
    const res = await post("confirm", d, issue === "reviewId" ? "old" : reviewId, issue !== "rights");
    assert.equal(res.statusCode, 409);
    assert(!res.headers["content-disposition"]);
  });
}

test("NS-068D local confirmation is single-use, cannot publish or change Mobile pause", async (t) => {
  const { root, post, d, change } = await fixture(t);
  const db = new DatabaseSync(join(root, "release-drafts.sqlite"));
  try {
    initQueue(db);
    db.exec("INSERT INTO publication_pause VALUES (1)");
    const first = (await post("review", d)).json();
    change();
    assert.equal((await post("confirm", d, first.reviewId)).statusCode, 409);
    const review = (await post("review", d)).json();
    const res = await post("confirm", d, review.reviewId);
    assert.equal(res.statusCode, 200);
    assert.equal(res.rawPayload.toString("ascii", 0, 2), "PK");
    assert(res.rawPayload.includes(Buffer.from("edition.json")));
    assert.equal((await post("confirm", d, review.reviewId)).statusCode, 409);
    assert.equal((await post("publish", d, review.reviewId)).json().error, desktopBlock);
    assert.equal(db.prepare("SELECT * FROM publications").all().length, 0);
    assert.equal(db.prepare("SELECT * FROM publication_pause").all().length, 1);
  } finally {
    db.close();
  }
});

test("NS-068D proof binds order, cover, metadata, source, versions, methods and checksums", () => {
  const d = draft();
  d.works.push(newChoice("castle", 1));
  const packet = {
    edition: {
      version: 1,
      works: [{ downloads: { qhd: { sha256: "original", width: 2560 } } }],
    } as unknown as DesktopEdition,
    sources: [],
  };
  const receipt = () => desktopFingerprint(d, "base", "review", packet);
  const changes = [
    () => d.works.reverse(),
    () => (d.cover = "castle:1"),
    () => (d.description = "Different"),
    () => (d.works[0].method = "ai"),
    () => (d.works[0].manual = "test"),
    () => (d.works[0].title = "City"),
    () => d.revision++,
    () => packet.edition.works[0].downloads.qhd.width++,
    () => (packet.edition.works[0].downloads.qhd.sha256 = "other"),
    () => Object.assign(packet.edition, { version: 2 }),
  ];
  for (const change of changes) {
    const before = receipt();
    change();
    assert.notEqual(receipt(), before);
  }
});
