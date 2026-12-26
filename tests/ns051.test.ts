import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { artisticInstructions, generateBatch } from "../src/codex.ts";
import { COLLECTION_FORMATS, FORMAT_DIRECTION } from "../src/collectionFormat.ts";
import { restorePlanner } from "../web/src/settings.ts";
import { summarizeTaste, type TasteObservation } from "../server/tasteProfile.ts";
import { parseExperiment, tasteImports } from "../server/tasteImport.ts";
import { tasteContext, tasteView, updateTaste } from "../server/taste.ts";
import { H, reliabilityEnv } from "./fixtures/reliability.ts";
import { validatePlan } from "../src/promptPlan.ts";
import { planV3 } from "./fixtures/strictPlan.ts";

test("new planner defaults and stored explicit choices", () => {
  const fresh = restorePlanner(null);
  assert.equal(fresh.mode, "freedom");
  assert.equal(fresh.artDirection, "character");
  assert.equal(fresh.memory, true);
  assert.equal(fresh.requireReference, false);
  const old = { ...fresh, mode: "enhanced", memory: false, requireReference: true, artDirection: "cinematic", referenceLibrary: false };
  assert.deepEqual(restorePlanner(JSON.stringify(old)), old);
});

test("profile separates defects, rating, publish and concept; caps related variants; accounts for disagreement and age", () => {
  const date = "2026-12-01T00:00:00.000Z";
  const recent = Date.parse(date);
  const concept: TasteObservation = { source: "a", scene: "one", date, rating: 5, publish: false, reasons: ["concept", "anatomy"] };
  const repeats = Array<TasteObservation>(6).fill(concept);
  const initial = summarizeTaste(repeats, [], [], recent);
  assert.equal(initial.counts.publish, 0);
  assert.equal(initial.counts.rated, 6);
  assert.equal(initial.axes.find(s => s.id === "concept")?.scenes, 1);
  assert.equal(initial.text, "");
  const rows = [...repeats, { ...concept, source: "b" }, { ...concept, source: "b", scene: "two" }];
  const accepted = summarizeTaste(rows, [], [], recent);
  assert.deepEqual(accepted.selected, ["concept"]);
  assert.match(accepted.text, /advisory/);
  assert.doesNotMatch(accepted.text, /anatomy/i);
  assert.equal(summarizeTaste(rows, [], ["concept"], recent).text, "");
  assert.equal(summarizeTaste(rows, [], [], recent + 4 * 365 * 86400_000).text, "");
  rows.push({ ...concept, source: "b", reasons: ["idea"] });
  assert.equal(summarizeTaste(rows, [], [], recent).text, "");
});

test("Library feedback round trips independently per variant; removing rating and reasons leaves the X mark", async t => {
  const e = await reliabilityEnv(t);
  await e.make("audit");
  const url = "/api/collections/audit/frames/1/variants/1/feedback";
  const original = { independent: true, rating: 5, reasons: ["concept", "anatomy"], note: "Keep the concept" };
  assert.equal((await e.put(url, original)).statusCode, 200);
  const get = () => e.get("/api/collections/audit/image-feedback");
  const saved = (await get()).images;
  assert.equal(saved["1-1"].rating, 5);
  assert.equal(saved["1-1"].publish, undefined);
  assert.equal(saved["1-1"].verdict, null);
  const mark = await e.put(url, { independent: true, publish: true });
  assert.equal(mark.json().feedback.publish, true);
  assert.equal(e.fake.plans.length, 0);
  assert.equal(e.fake.submits.length, 0);
  await e.put(url.replace("/variants/1/", "/variants/2/"), { independent: true, rating: 2 });
  await e.put(url, { independent: true, rating: null, reasons: [], note: "" });
  const result = await tasteView(e.collectionsDir);
  assert.equal(result.profile.counts.publish, 1);
  assert.equal(result.profile.counts.rated, 1);
  assert.equal(result.profile.counts.defects, 0);
  assert.equal((await e.put(url, { independent: true, publish: null })).json().feedback, null);
  assert.equal((await e.put(url, { independent: true, reasons: ["invalid"] })).statusCode, 400);
});

test("existing 1.0 file remains byte-identical on read; manual preferences edit, clear and toggle through the planner", async t => {
  const e = await reliabilityEnv(t);
  await e.make("recent-pose");
  const old = '{"version":1,"enabled":false,"edits":{"historic":{"text":"saved user choice","excluded":true}}}';
  const file = join(e.collectionsDir, ".personal-taste.json");
  await writeFile(file, old);
  assert.equal((await tasteView(e.collectionsDir)).enabled, false);
  assert.equal(await readFile(file, "utf8"), old);
  const added = await updateTaste(e.collectionsDir, { action: "preference", text: "Prefer oblique profile views" });
  const { id } = added.profile.explicit[0];
  await updateTaste(e.collectionsDir, { action: "preference", id, text: "Prefer quiet studio lighting" });
  await updateTaste(e.collectionsDir, { action: "toggle", enabled: true });
  const request = async () => {
    const response = await e.app.inject({ method: "POST", url: "/api/autopilot/start", headers: H,
      payload: { theme: "Use harsh daylight for a seaside series", collectionFormat: "thematic", creativeMemory: true } });
    assert.equal(response.statusCode, 202);
    await e.settle();
    return e.fake.plans.at(-1)!;
  };
  const enabled = await request();
  assert.match(enabled.preferences!, /quiet studio lighting/);
  assert.match(enabled.history!, /recent-pose/);
  assert.equal(enabled.enhanced, undefined);
  assert.equal(enabled.requireReference, undefined);
  await updateTaste(e.collectionsDir, { action: "toggle", enabled: false });
  assert.equal((await request()).preferences, undefined);
  await updateTaste(e.collectionsDir, { action: "preference", id, text: "" });
  assert.equal((await tasteView(e.collectionsDir)).profile.explicit.length, 0);
  assert.match(await readFile(file, "utf8"), /saved user choice/);
});

function experimentFixture() {
  const order = Array.from({ length: 16 }, (_, i) => [String(i + 1).padStart(2, "0"), "ABCD"[i % 4] + (Math.floor(i / 4) + 1)]);
  const key = Object.fromEntries(order);
  const works = Object.fromEntries(order.map(([n]) => [n, { rating: n === "01" ? 5 : null,
    publish: false, like: false, anatomy: n === "01", comment: n === "01" ? "User comment" : "" }]));
  return { key, votes: { version: 1, works, scenes: Array.from({ length: 4 }, () => ({ none: false, best: null })) } };
}

test("experiment preview, duplicate protection, correct scene keys, omissions and isolated rollback", async t => {
  const e = await reliabilityEnv(t);
  const { key, votes } = experimentFixture();
  const experiments = join(e.root, "experiments");
  const path = join(experiments, "ns050-experiment", "reveal");
  await mkdir(path, { recursive: true });
  await writeFile(join(path, "key.json"), JSON.stringify(key));
  const options = { experiment: "ns050", filename: "after-midnight.json", votes };
  const review = await tasteImports(e.collectionsDir, { ...options, action: "preview" }, experiments);
  assert.equal(review.datasets.length, 0);
  assert.equal(review.candidate?.datasets[0].rows[0].comment, "User comment");
  assert.equal(review.candidate?.datasets[0].rows[1].rating, null);
  assert.equal(review.candidate?.profile.counts.publishNo, 0);
  assert.throws(() => parseExperiment("ns050", votes, { ...key, "01": "A2" }), /Ключ/);
  const stage = () => tasteImports(e.collectionsDir, { ...options, action: "stage" }, experiments);
  const results = await Promise.allSettled([stage(), stage()]);
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  await assert.rejects(stage(), /уже импортирован/);
  await updateTaste(e.collectionsDir, { action: "toggle", enabled: true });
  assert.equal((await tasteContext(e.collectionsDir)).text, "");
  assert.equal((await tasteImports(e.collectionsDir)).datasets.length, 1);
  assert.deepEqual((await tasteImports(e.collectionsDir, { action: "rollback", experiment: "ns050" })).datasets, []);
});

test("one fake CLI call per format, no skills in light mode, no mechanical word limit, explicit brief first", async t => {
  const e = await reliabilityEnv(t);
  const models = ["crimson-oath-v03", "duskrose"];
  const output = join(e.root, "plan.json");
  const stdin = join(e.root, "stdin.txt");
  const f = join(e.root, "fake.cjs");
  await writeFile(f, `const fs=require("node:fs"),args=process.argv; fs.appendFileSync(args[3], fs.readFileSync(0)); fs.copyFileSync(args[2],args[args.indexOf("-o")+1]);`);
  let calls = 0;
  for (const format of COLLECTION_FORMATS) {
    const plan = planV3("Idea", models);
    plan.frames[0].intent!.cast = ["brunette"];
    plan.frames[0].positive = "An adult woman, 28 years old, large breasts, natural proportions, brunette in a fitted satin dress, head to upper hips, direct eye contact, arms relaxed, coastal light.";
    if (format === "same-heroine" || format === "transformation") {
      assert.throws(() => validatePlan(plan,{ models, brief:"", collectionFormat:format }), /same identity/);
      // A repeated heroine has the same verbatim visual anchor in both frames.
      plan.frames[1].intent!.cast = ["brunette"];
      plan.frames[1].positive = plan.frames[1].positive.replace("chestnut bob","brunette");
    }
    await writeFile(output, JSON.stringify({ collections: [plan] }));
    const theme = "A billiard player with a cue, photographed from above";
    const result = await generateBatch({ models, count: 1, theme, director: "freedom", artDirection: "character", collectionFormat: format,
      requireReference: true, referenceLibrary: true, history: "Recent poses", preferences: "Confirmed personal taste", launcher: { command: process.execPath, args: [f, output, stdin] },
      resolutionProfile: format === "transformation" ? "wallpaper" : "standard", onContext: async ({ prompt, library }) => {
        calls++;
        assert.ok(prompt.includes(FORMAT_DIRECTION[format]));
        assert.match(prompt, /50–90 words|50.90 words/);
        assert.match(prompt, /Character Focus/);
        assert.match(prompt, /Clean Face/);
        assert.ok(prompt.includes(theme));
        assert.match(prompt, /Priority: explicit user wishes, format and order/);
        assert.match(prompt, /without assigning shots to frame numbers/);
        assert.doesNotMatch(prompt, /neurostudio-anima|anima_reference/);
        assert.equal(prompt.includes("phone lock screen"), format === "transformation");
        assert.equal(library, null);
      } });
    assert.equal(result.plans[0].frames[0].positive, plan.frames[0].positive);
    const stored = JSON.parse(JSON.stringify(result.plans[0]));
    assert.equal(stored.planningStyle, "light-freedom");
    assert.equal(validatePlan(stored, { models, lightFreedom: stored.planningStyle === "light-freedom" }).frames[0].positive, plan.frames[0].positive);
  }
  assert.equal(calls, 4);
  assert.equal((await readFile(stdin, "utf8")).match(/Confirmed personal taste/g)?.length, 4);
  assert.match(await artisticInstructions("freedom", true), /\$neurostudio-anima/);
});
