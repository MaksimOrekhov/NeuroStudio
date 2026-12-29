import test, { after, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import { h, type Ref } from "vue";
import { renderToString } from "vue/server-renderer";
import { frameKey, type DesktopChoice, type DesktopDraft } from "../src/desktopEdition.ts";

// Exercise the actual editor setup with the Library store from the same Vite graph.
const vite = await createServer({
  root: "web",
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
  appType: "custom",
});
after(() => vite.close());
const component = (await vite.ssrLoadModule("/src/components/DesktopEdition.vue")).default;
const { app } = await vite.ssrLoadModule("/src/store.ts");

interface Editor {
  collection: Ref<string>;
  draft: Ref<DesktopDraft>;
  load(id: string): void;
  add(frame: number, collectionId: string): void;
  run(action: string): Promise<void>;
  selected(w: DesktopChoice): string | undefined;
}

function source(id: string, count: number) {
  const frames = Array.from({ length: count }, (_, i) => ({
    frame: i + 1,
    variant: 1,
    image: "scene-0" + (i + 1) + "-v01.png",
  }));
  return {
    id,
    frames,
    status: "done",
    selections: {} as Record<number, number>,
    generation: { resolutionProfile: "desktop", contentMode: id === "B" ? "character" : "scenery" },
  };
}

async function editor(t: TestContext, origin?: string) {
  const a = source("A", 2);
  a.frames.push({ frame: 1, variant: 2, image: "scene-01-v02.png" });
  a.selections[1] = 2;
  const sparse = source("S", 3);
  sparse.frames[1].image = "";
  app.collections = [a, source("B", 1), source("C", 2), sparse];
  let saved: DesktopDraft[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "/api/desktop-drafts");
    const { action, draft } = JSON.parse(String(init.body));
    if (action === "save") {
      const updated = { ...draft, id: "saved", revision: draft.revision + 1 };
      saved = [updated];
      return Response.json(updated);
    }
    if (action === "delete") saved = [];
    return Response.json(saved);
  });
  // Capture bindings in setup without adding test-only exports to the component.
  let ui!: Editor;
  await renderToString(
    h(
      {
        ...component,
        setup(props: object, context: object) {
          ui = component.setup(props, context);
          return ui;
        },
      },
      { collectionId: origin },
    ),
    {},
  );
  await ui.run("list");
  return ui;
}

const keys = (ui: Editor) => ui.draft.value.works.map(frameKey);

for (const other of ["B", "C"]) {
  test("NS-068D R2 new from A after switching to " + other + " and loading a saved draft", async (t) => {
    const ui = await editor(t, "A");
    await ui.run("save");
    await ui.run("list");
    ui.collection.value = other;
    ui.load("saved");
    ui.load("");
    assert.deepEqual(keys(ui), ["A:1", "A:2"]);
    assert.equal(ui.draft.value.cover, "A:1");
    assert.equal(ui.collection.value, "A");
    assert.equal(ui.draft.value.id, "");
  });
}

test("NS-068D R2 deleting after switching to B and reopening both restore A", async (t) => {
  const ui = await editor(t, "A");
  await ui.run("save");
  ui.collection.value = "B";
  Object.defineProperty(globalThis, "window", { value: { confirm: () => true }, configurable: true });
  try {
    await ui.run("delete");
  } finally {
    Reflect.deleteProperty(globalThis, "window");
  }
  assert.deepEqual(keys(ui), ["A:1", "A:2"]);
  assert.equal(ui.collection.value, "A");
  await ui.run("list");
  assert.deepEqual(keys(ui), ["A:1", "A:2"]);
});

test("NS-068D R2 global new is empty, manual Character and Scenery retain independent identities", async (t) => {
  const ui = await editor(t);
  ui.collection.value = "B";
  ui.add(1, ui.collection.value);
  ui.add(1, ui.collection.value);
  ui.collection.value = "A";
  ui.add(1, ui.collection.value);
  assert.deepEqual(keys(ui), ["B:1", "A:1"]);
  assert.equal(ui.draft.value.cover, "B:1");
  await ui.run("save");
  await ui.run("list");
  assert.deepEqual(keys(ui), ["B:1", "A:1"]);
  ui.load("");
  assert.deepEqual(keys(ui), []);
  assert.equal(ui.draft.value.cover, "");
});

test("NS-068D R2 unavailable frames, stale buttons and missing collections cannot add a work", async (t) => {
  const ui = await editor(t, "S");
  assert.deepEqual(keys(ui), ["S:1", "S:3"]);
  ui.add(2, ui.collection.value);
  ui.collection.value = "B";
  ui.add(2, ui.collection.value);
  ui.add(1, "S"); // stale button from the previous collection
  ui.collection.value = "missing";
  ui.add(1, ui.collection.value);
  assert.deepEqual(keys(ui), ["S:1", "S:3"]);
  app.collections = [];
  ui.load("");
  assert.deepEqual(keys(ui), []);
});

test("NS-068D R2 a stale source button cannot add a different work at the same position", async (t) => {
  const ui = await editor(t);
  ui.collection.value = "B";
  ui.add(1, "A");
  assert.deepEqual(keys(ui), []);
  ui.add(1, "B");
  assert.deepEqual(keys(ui), ["B:1"]);
});

test("NS-068D R2 reopening uses current Best, keeps explicit variant and preserves saved draft", async (t) => {
  const ui = await editor(t, "A");
  const files = () => ui.draft.value.works.map(ui.selected);
  assert.deepEqual(files(), ["scene-01-v02.png", "scene-02-v01.png"]);
  ui.draft.value.works[0].manual = "scene-01-v01.png";
  await ui.run("save");
  ui.load("");
  assert.equal(files()[0], "scene-01-v02.png");
  ui.load("saved");
  assert.equal(files()[0], "scene-01-v01.png");
  ui.draft.value.works[0].manual = "";
  ui.load("saved");
  assert.equal(files()[0], "scene-01-v01.png");
  app.collections[0].selections[1] = 1;
  await ui.run("list");
  assert.equal(ui.draft.value.works[0].manual, "");
  assert.equal(files()[0], "scene-01-v01.png");
});
