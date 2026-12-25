import { requiredMaterial, requiredTopics } from "../src/animaSkill.ts";
import { clockWarning } from "../src/clockZone.ts";
import { crop } from "../src/releaseMetadata.ts";
import { executablePrompt } from "../src/negativePrompt.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {
  ComfyClient,
  applyParams,
  loadWorkflow,
  type Graph,
} from "../src/comfy.ts";
import { generateBatch } from "../src/codex.ts";
import { planV3 } from "./fixtures/strictPlan.ts";

const base = await loadWorkflow("workflows/anima-crimson-oath.api.json");
test("production template has empty negative conditioning", () => {
  assert.equal(base["90:75"].inputs.text, "");
});
function fixture() {
  return {
    bad: { class_type: "CLIPTextEncode", inputs: { text: "hidden" } },
    first: { class_type: "KSampler", inputs: { negative: ["bad", 0] } },
    second: {
      class_type: "KSamplerAdvanced",
      inputs: { negative: ["bad", 0] },
    },
  } as Graph;
}
async function submitted(graph: Graph, negative?: string) {
  let sent: Graph = {};
  const client = new ComfyClient("http://local", async (_, options) => {
    sent = JSON.parse(String(options?.body)).prompt;
    return Response.json({ prompt_id: "ok" });
  });
  await client.submit(graph, "test", negative);
  return sent;
}
test("nested graph and renamed samplers normalized at HTTP boundary", async () => {
  const original = fixture();
  const sent = await submitted({
    ...original,
    sub: { class_type: "Group", inputs: { workflow: fixture() } },
  });
  assert.equal(sent.bad.inputs.text, "");
  assert.equal((sent.sub.inputs.workflow as Graph).bad.inputs.text, "");
  assert.equal(original.bad.inputs.text, "hidden");
});
test("explicit negative only at opt-in", async () => {
  assert.equal(
    (await submitted(fixture(), "chosen")).bad.inputs.text,
    "chosen",
  );
});
async function plan(required: boolean, wallpaper: boolean, enhanced = true) {
  let prompt = "";
  const models = ["duskrose"];
  const r = await generateBatch({
    models,
    director: "freedom",
    count: 1,
    enhanced,
    requireReference: required,
    resolutionProfile: wallpaper ? "wallpaper" : "standard",
    referenceLibrary: false,
    onContext: async (c) => {
      prompt = c.prompt;
    },
    launcher: {
      command: process.execPath,
      args: [
        "-e",
        `const fs=require("node:fs");const prompt=fs.readFileSync(0,"utf8");if(process.argv[2] && !prompt.includes(process.argv[2]))process.exit(1);fs.writeFileSync(process.argv[process.argv.indexOf("-o")+1],process.argv[1])`,
        "--",
        JSON.stringify({ collections: [planV3("Sea", models)] }),
        required && enhanced ? await requiredMaterial() : "",
      ],
    },
  });
  return { r, prompt };
}
test("required Anima material and clock placement reach the planner", async () => {
  const { prompt, r } = await plan(true, true);
  assert.deepEqual(r.suppliedTopics, requiredTopics);
  assert.deepEqual(r.deliveredTopics, []);
  assert.match(prompt, /11.*21\.45/);
  for (const key of [
    "composition",
    "pose",
    "view",
    "light",
    "materials",
    "expression",
    "fashion",
  ])
    assert.ok(prompt.includes("Anima/" + key));
});

test("optional, disabled, unavailable and standard profile", async () => {
  const optional = await plan(false, false);
  assert.doesNotMatch(optional.prompt, /Anima\/composition|21\.45/);
  const disabled = await plan(true, true, false);
  assert.doesNotMatch(disabled.prompt, /Anima\/composition/);
  assert.match(disabled.prompt, /21\.45/);
  await assert.rejects(requiredMaterial("missing-reference"), /Enhanced/);
});
test("legacy sidecar remains intact while regeneration drops hidden text", () => {
  const old = structuredClone(base);
  old["90:75"].inputs.text = "old";
  const replay = applyParams(old, { positive: "edited", seed: 15 });
  assert.equal(old["90:75"].inputs.text, "old");
  assert.equal(replay["90:75"].inputs.text, "");
  assert.deepEqual(replay["90:76"].inputs, {
    ...old["90:76"].inputs,
    seed: 15,
  });
});
test("condition chains and multiple encoders, unresolved or shared inputs fail closed", async () => {
  const g = fixture();
  g.extra = structuredClone(g.bad);
  g.both = {
    class_type: "ConditioningCombine",
    inputs: { conditioning_1: ["bad", 0], conditioning_2: ["extra", 0] },
  };
  g.first.inputs.negative = ["both", 0];
  assert.deepEqual(executablePrompt(g).state, {
    samplers: 2,
    encoders: 2,
    textEnabled: false,
  });
  const sent = await submitted(g);
  assert.equal(sent.extra.inputs.text, "");
  assert.deepEqual(sent.first.inputs.negative, ["both", 0]);
  g.first.inputs.positive = ["bad", 0];
  await assert.rejects(submitted(g), /conditioning/);
  delete g.first.inputs.positive;
  g.first.inputs.negative = ["absent", 0];
  await assert.rejects(submitted(g), /conditioning/);
  g.first.inputs.negative = ["both", 0];
  g.both.inputs.conditioning_2 = ["both", 0];
  await assert.rejects(submitted(g), /conditioning/);
});
test("clock collision uses projected bounds and preserves horizontal escape", () => {
  const rect = crop(1440, 2560, 9 / 19.5, [0.5, 0.5], true);
  const box = {
    kind: "eye" as const,
    left: 0.48,
    right: 0.52,
    top: 0.14,
    bottom: 0.18,
  };
  const check = (b: typeof box) => clockWarning([b], 1440, 2560, rect);
  assert.match(check(box), /глаза.*сдвиг/);
  assert.equal(check({ ...box, top: 0.22, bottom: 0.27 }), "");
  assert.equal(check({ ...box, left: 0.05, right: 0.2 }), "");
  const side = { ...box, left: 0.36, right: 0.39 };
  assert.match(check(side), /глаза/);
  assert.doesNotMatch(check(side), /сдвиг/);
  assert.equal(
    clockWarning(
      [side],
      1440,
      2560,
      crop(1440, 2560, 9 / 19.5, [1, 0.5], true),
    ),
    "",
  );
  assert.match(
    clockWarning(
      [
        { ...box, kind: "face" },
        { ...box, kind: "accessory" },
      ],
      1440,
      2560,
      rect,
    ),
    /лицо.*аксессуар/,
  );
  assert.match(clockWarning(undefined, 1440, 2560, rect), /вручную/);
});

test("bundled workflows have empty negative encoders on disk", async () => {
  const { readFile, readdir } = await import("node:fs/promises");
  const files = [
    "anima-crimson-oath.api.json",
    ...(await readdir("workflows/experiments"))
      .filter((f) => f.startsWith("ns-025-") && f.endsWith(".api.json"))
      .map((f) => "experiments/" + f),
  ];
  for (const name of files) {
    const original = JSON.parse(await readFile("workflows/" + name, "utf8"));
    const { graph, state } = executablePrompt(original);
    assert.ok(state.samplers && state.encoders);
    assert.deepEqual(graph, original);
  }
});
