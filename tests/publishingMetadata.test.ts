import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import Fastify from "fastify";
import { projectRelease, type Package } from "../server/desktopEdition.ts";
import { desktopMetadata } from "../server/desktopMetadata.ts";
import { DesktopStore } from "../server/desktopExport.ts";
import { checkDesktop, discovery, premiumDiscovery, response } from "../server/desktopProtocol.ts";
import { newChoice, frameKey } from "../src/desktopEdition.ts";
import { suggest } from "../web/src/desktopSuggestions.ts";
import { localSuggestions } from "../server/releaseSuggestions.ts";
import { pixels } from "../server/releasePixels.ts";

test("Desktop v2 defaults to dry run and rejects activation or downgrade", () => {
  assert.equal(checkDesktop(discovery), discovery);
  assert.equal(checkDesktop(premiumDiscovery, 2), premiumDiscovery);
  for (const d of [
    discovery,
    { ...premiumDiscovery, dryRun: false },
    { ...premiumDiscovery, capability: "other" },
  ]) {
    assert.throws(() => checkDesktop(d, 2));
    assert.throws(() => response(JSON.stringify({ version: 1, ok: true, data: d }), 2));
  }
  assert.throws(() => checkDesktop({ ...premiumDiscovery, operations: discovery.operations }, 2));
  assert.throws(
    () => response(JSON.stringify({ version: 1, ok: false, error: { code: "UNSUPPORTED_VERSION" } }), 2),
    /Premium QHD/,
  );
});

test("Desktop suggestions preserve edited, rejected, accepted and legacy fields by work", () => {
  const a = newChoice("a", 1),
    b = newChoice("a", 2);
  a.title = "Legacy";
  suggest(a, { title: "Local", alt: "A" }, "1", false);
  assert.equal(a.title, "Legacy");
  a.alt = "Manual";
  suggest(a, { alt: "New" }, "2", true);
  assert.equal(a.alt, "Manual");
  suggest(b, { alt: "Second", title: "Clouds" }, "3", false);
  b.alt = "";
  suggest(b, { alt: "Replaced", title: "Bay" }, "3", true);
  assert.equal(b.alt, "");
  b.suggestions!.accepted = true;
  suggest(b, { title: "Morning" }, "4", true);
  assert.equal(b.title, "Bay");
  assert.equal(b.suggestions!.accepted, false);
  assert.deepEqual(
    [a, b].reverse().map((w) => [frameKey(w), w.title]),
    [
      ["a:2", "Bay"],
      ["a:1", "Legacy"],
    ],
  );
});

test("Desktop local analysis uses the selected pixels, refuses private inputs and stale Vision consent", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "studio-analysis-"));
  const app = Fastify(),
    dir = join(root, "collections"),
    folder = join(dir, "bay"),
    batches = join(root, "batches");
  t.after(async () => {
    await app.close();
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(folder, { recursive: true });
  await mkdir(batches);
  const png = "scene-01.png";
  const bytes = await sharp({ create: { width: 2560, height: 1440, channels: 3, background: "#124578" } })
    .png()
    .toBuffer();
  await writeFile(join(folder, png), bytes);
  const write = (privacy: string) =>
    writeFile(
      join(folder, "collection.json"),
      JSON.stringify({
        frames: [{ frame: 1, variant: 1, status: "done", png }],
        status: "done",
        frameCount: 1,
        releasePrivacy: privacy,
        generation: { resolutionProfile: "desktop", contentMode: "scenery" },
      }),
    );
  await write("public");
  let calls = 0;
  desktopMetadata(app, new DesktopStore(dir), batches, root, async () => {
    calls++;
    throw Error();
  });
  const post = (consent = false, origin = "http://local") =>
    app.inject({
      method: "POST",
      url: "/api/desktop-metadata",
      headers: { origin, host: "local" },
      payload: { works: [newChoice("bay", 1)], consent, expected: ["old"] },
    });
  assert.equal((await post(false, "http://other")).statusCode, 403);
  const local = await post();
  assert.equal(local.statusCode, 200, local.body);
  const data = local.json();
  assert.deepEqual(data.options["bay:1"], ["original"]);
  assert.deepEqual(data.works[0].palette, ["#124578"]);
  assert.equal(data.available, false);
  assert.equal((await post(true)).statusCode, 409);
  await write("private");
  assert.equal((await post()).statusCode, 409);
  assert.equal((await post(true)).statusCode, 409);
  assert.equal(calls, 0);
  const one = localSuggestions([await pixels(bytes, "test")], "character");
  assert.match(one.title, / Portrait$/);
});

test("Desktop v1/v2 metadata requires the negotiated dictionary and preserves selection order", () => {
  const releaseMetadata = {capability:"desktop.releaseMetadata.v1",themes:["Nature","Mythology"]};
  for (const [version,contract] of [[1,discovery],[2,premiumDiscovery]] as const) {
    const checked = checkDesktop({...contract,releaseMetadata},version);
    assert.ok("releaseMetadata" in checked);
    const p = {edition:{version,release:{title:"Lake"}},editorial:{
      description:" A quiet lake. ",themes:["Mythology","Nature"]}} as Package;
    projectRelease(p,checked.releaseMetadata.themes);
    assert.deepEqual(p.edition.release,{title:"Lake",description:"A quiet lake.",themes:["Mythology","Nature"]});
    projectRelease(p);
    assert.deepEqual(p.edition.release,{title:"Lake"});
    assert.equal(p.editorial?.description," A quiet lake. ");
    for (const themes of [["Myth"],["Nature","Nature"]]) {
      p.editorial = {description:"",themes};
      assert.throws(()=>projectRelease(p,releaseMetadata.themes));
    }
    p.editorial = {description:"a".repeat(301)};
    assert.throws(()=>projectRelease(p,releaseMetadata.themes));
    p.editorial = {description:"  "};
    projectRelease(p,releaseMetadata.themes);
    assert.deepEqual(p.edition.release,{title:"Lake"});
  }
});
