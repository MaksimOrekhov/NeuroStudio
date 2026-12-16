import { resolveCollectionFormat } from "../src/collectionFormat.ts";
import { listCollections } from "../server/collections.ts";
import { creativeMemory, MEMORY_LIMIT, saveCreativeMemory } from "../src/creativeMemory.ts";
import { mkdir, mkdtemp, readFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { ComfyClient, loadWorkflow } from "../src/comfy.ts";
import { CodexError, directorMode, generatePlan } from "../src/codex.ts";
import { buildJobs, runCollection, slugify } from "../src/collection.ts";
import { autoMix } from "../src/imageModels.ts";
import { parseFrames, parseVariations, summarize, validatePlan } from "../src/promptPlan.ts";

const root = resolve(import.meta.dirname, "..");
const USAGE = `Usage: npm run autopilot -- [--execute] [--theme "text"] [--plan file.json]
  (default)   Dry run: validate a saved plan (docs/examples/prompt-plan.sample.json), no Codex, no ComfyUI.
  --execute   Real run: Codex plan (unless --plan is given) -> ComfyUI -> one PNG per frame x variation in output/collections/.
  --format    free | same-heroine | thematic | transformation (new plans only)
  --theme     Optional theme hint for Codex.
  --plan      Use this plan file instead of calling Codex.
  --variations 1|2|4  Seed variants per scene (default 1).
  --frames 1-4        Frames in the collection (default 4; Auto Mix of the image models).`;

const argv = process.argv.slice(2);
if (argv.includes("--help")) {
  console.log(USAGE);
  process.exit(0);
}
const execute = argv.includes("--execute");
const opt = (name: string) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
const planFile = opt("--plan");
const theme = opt("--theme")?.trim() || undefined;
const collectionsDir = join(root, "output/collections");
const variations = parseVariations(opt("--variations") ? Number(opt("--variations")) : undefined);
const frames = parseFrames(opt("--frames") ? Number(opt("--frames")) : undefined);

async function main() {
  if (argv.includes("--format") && (!opt("--format") || planFile || !execute)) {
    throw new Error("--format needs a value and applies only to --execute without --plan");
  }
  const t0 = Date.now();
  let codex: { director: string; seconds: number; tokens: unknown } | undefined;
  let plan;
  let planningId: string | undefined;
  if (planFile || !execute) {
    const file = resolve(planFile ?? join(root, "docs/examples/prompt-plan.sample.json"));
    const raw = JSON.parse(await readFile(file, "utf8"));
    // A Plan v3 (Russian metadata present) is checked against its own model assignment; older plans the old way.
    plan = validatePlan(raw, raw?.concept?.titleRu ? { models: raw.frames?.map((f: { model: string }) => f.model) } : { legacy: true });
    console.log(`Plan loaded from ${file}`);
  } else {
    console.log("Asking Codex for a plan (1 request)...");
    const director = directorMode();
    const collectionFormat = resolveCollectionFormat(opt("--format"), director);
    let history = "";
    if (director === "freedom") {
      const recent = theme ? [] : await listCollections(collectionsDir, MEMORY_LIMIT);
      const memory = await creativeMemory(collectionsDir, recent, theme);
      const traces = join(root, "output/cli-planning");
      await mkdir(traces, { recursive: true });
      const trace = await mkdtemp(join(traces, Date.now().toString(36) + "-"));
      planningId = basename(trace);
      await saveCreativeMemory(trace, memory);
      console.log("Creative memory:", trace);
      history = memory.text;
    }
    const r = await generatePlan({ director, collectionFormat, theme, history, models: autoMix(frames) });
    plan = r.plan;
    codex = { director, seconds: r.ms / 1000, tokens: r.tokens };
    console.log(`Codex: ${(r.ms / 1000).toFixed(1)}s, tokens: ${r.tokens ? JSON.stringify(r.tokens) : "n/a"}`);
  }
  console.log("\n" + summarize(plan) + "\n");

  const base = await loadWorkflow(join(root, "workflows/anima-crimson-oath.api.json"));
  const slug = slugify(plan.concept.title);
  const jobs = buildJobs(plan, base, slug, variations);
  console.log("Queue: " + jobs.map((j) => `${j.file}:${j.model}`).join(" -> "));
  if (!execute) {
    console.log(`\nDry run OK (plan valid, ${jobs.length} jobs built). Use --execute for a real run.`);
    return;
  }

  const date = new Date().toISOString().slice(0, 10);
  const dir = join(collectionsDir, `${date}-${slug}-${planningId ?? Date.now().toString(36)}`);
  const client = new ComfyClient(process.env.COMFY_URL ?? "http://127.0.0.1:8188");
  const m = await runCollection({ plan, jobs, dir, client, codex, log: console.log });
  const total = (Date.now() - t0) / 1000;
  console.log(`\nCollection ${m.status}: ${dir}`);
  console.log(`Total ${total.toFixed(0)}s (Codex ${codex ? codex.seconds.toFixed(0) : 0}s, ComfyUI ${m.comfySeconds?.toFixed(0)}s)`);
}

main().catch((e) => {
  const m = (e as { manifest?: { dir: string } }).manifest;
  console.error(`\nFAILED (${(e as Error).name}): ${(e as Error).message}`);
  if (m) console.error(`Partial results and prompt_ids: ${m.dir}\collection.json`);
  if (e instanceof CodexError) console.error(`${e.code}. No retry was made.`);
  process.exit(1);
});
