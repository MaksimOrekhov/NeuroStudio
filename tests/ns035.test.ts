import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { directorMode, generateBatch, generatePlan } from "../src/codex.ts";
import { validatePlan } from "../src/promptPlan.ts";
import { formatVisualHistory } from "../src/visualHistory.ts";
import { planV3 } from "./fixtures/strictPlan.ts";

const models = ["duskrose"];
const positive = "A laughing adult woman in a linen suit watches the tide turn, huge breast";

test("free prose needs no age, prefix or paragraph layout; explicit ages and identity still matter", () => {
  const plan = planV3("Tide", models);
  plan.frames[0].positive = positive;
  assert.equal(validatePlan(plan, { models }).frames[0].positive, positive);
  assert.throws(() => validatePlan(plan, { models, requireAge: true }), /adult age/);
  for (const age of ["20 years old", "19-year-old", "18–25 years old"]) {
    plan.frames[0].positive = positive + ", " + age;
    assert.throws(() => validatePlan(plan, { models }), /adult age/);
  }
  plan.frames[0].positive = positive.replace("adult woman", "woman");
  assert.throws(() => validatePlan(plan, { models }), /adult woman/);
});

test("CLI and batch launchers default to freedom; classic stays available for comparison", async () => {
  assert.throws(() => directorMode("typo"), /NS_DIRECTOR/);
  const old = process.env.NS_DIRECTOR;
  const dir = await mkdtemp(join(tmpdir(), "ns035-"));
  const file = join(dir, "stdin");
  const plan = planV3("Tide", models);
  const generated = positive.replace("watches the tide turn","stands on shore").replace("huge breast", "large breasts, natural proportions") + ", 29 years old, knee-up, arms relaxed, direct eye contact";
  plan.frames[0].positive = generated;
  plan.frames[0].intent!.cast = ["linen suit"];
  const script = [
    'const fs = require("node:fs"), args = process.argv;',
    'fs.writeFileSync(args[1], fs.readFileSync(0));',
    'const batch = JSON.parse(fs.readFileSync(args[args.indexOf("--output-schema")+1])).properties.collections;',
    'const p = JSON.parse(args[2]);',
    'fs.writeFileSync(args[args.indexOf("-o")+1], JSON.stringify(batch ? { collections: [p] } : p));'
  ].join("\n");
  const launcher = { command: process.execPath, args: ["-e", script, "--", file, JSON.stringify(plan)] };
  const opts = { launcher, models, theme: "Moon tide", avoid: ["Old waves"] };
  try {
    delete process.env.NS_DIRECTOR;
    const one = await generatePlan(opts);
    assert.equal(one.plan.frames[0].positive, generated);
    const single = await readFile(file, "utf8");
    assert.ok(single.includes("The heroine is the artwork."));
    assert.ok(!single.includes("User composition requirements"));
    const history = formatVisualHistory([{ title: "Sea", look: "dark hair", outfit: "linen", place: "coast" }], 4500, true);
    const batch = await generateBatch({
      ...opts, count: 1, preferences: "PREFERENCES", history,
      theme: "Moon tide on a crowded pier",
      composition: { global: { viewpoint: "directly_overhead" } },
    });
    assert.equal(batch.plans[0].frames[0].positive, generated);
    const sent = await readFile(file, "utf8");
    for (const fragment of [
      "Creative Freedom", "The heroine is the artwork.", "theme, setting and composition take priority",
      "Moon tide on a crowded pier", "View height and direction: directly overhead",
      "Old waves", "dark hair", "PREFERENCES", "Frame 1: duskrose",
    ]) assert.ok(sent.includes(fragment), fragment);
    assert.doesNotMatch(sent, /do NOT repeat|90-150|chiaroscuro|house format/i);
    process.env.NS_DIRECTOR = "classic";
    await assert.rejects(generatePlan({ ...opts, launcher: { ...launcher, args: [...launcher.args.slice(0, -1), JSON.stringify(plan).replace(generated, positive)] } }), /adult age/);
    const classic = await readFile(file, "utf8");
    assert.match(classic, /strong chiaroscuro/);
    assert.ok(!classic.includes("The heroine is the artwork."));
  } finally {
    if (old === undefined) delete process.env.NS_DIRECTOR;
    else process.env.NS_DIRECTOR = old;
    await rm(dir, { recursive: true, force: true });
  }
});
