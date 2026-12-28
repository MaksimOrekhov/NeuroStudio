import { parseContentMode, sceneryFormat } from "../src/contentMode.ts";
import { sceneryMemory } from "../src/scenery.ts";
import { savedPlan } from "./savedPlan.ts";
import { resolveCollectionFormat } from "../src/collectionFormat.ts";
import { tasteContext, tasteView, updateTaste } from "../server/taste.ts";
import { writeAtomic } from "../src/persistence.ts";
import { planningHistory } from "../server/collections.ts";
import { creativeMemory, MEMORY_LIMIT, saveCreativeMemory } from "../src/creativeMemory.ts";
import { mkdir, mkdtemp } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { parseResolutionProfile, resolutions } from "../src/resolution.ts";
import { ComfyClient, loadWorkflow, withResolution } from "../src/comfy.ts";
import { skillVersion } from "../src/animaSkill.ts";
import { CodexError, directorMode, generatePlan } from "../src/codex.ts";
import { buildJobs, runCollection, slugify } from "../src/collection.ts";
import { autoMix } from "../src/imageModels.ts";
import { parseFrames, parseVariations, summarize } from "../src/promptPlan.ts";

const root = resolve(import.meta.dirname, "..");
const USAGE = `Usage: npm run autopilot -- [--execute] [--theme "text"] [--plan file.json]
  (default)   Dry run: validate a saved plan (docs/examples/prompt-plan.sample.json), no Codex, no ComfyUI.
  --execute   Real run: Codex plan (unless --plan is given) -> ComfyUI -> one PNG per frame x variation in output/collections/.
  --enhanced  Use Enhanced Creative Freedom with local skill and no memory (add --memory to include it).
  --format    free | same-heroine | thematic | transformation (new plans only)
  --taste     show [--format name] | on | off | local | rebuild (standalone, shared with Web UI; rebuild sends reasons to Codex).
  --theme     Optional theme hint for Codex.
  --plan      Use this plan file instead of calling Codex.
  --content   character | scenery (new plans only)
  --resolution standard | wallpaper | desktop (defaults to saved plan or standard)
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
const collectionsDir = process.env.COLLECTIONS_DIR ?? join(root, "output/collections");
const variations = parseVariations(opt("--variations") ? Number(opt("--variations")) : undefined);
const frames = parseFrames(opt("--frames") ? Number(opt("--frames")) : undefined);

async function main() {
  if (argv.includes("--taste")) {
    const action = opt("--taste");
    const format = resolveCollectionFormat(opt("--format"), directorMode());
    if ((argv.length !== 2 && !(action === "show" && argv.length === 4 && opt("--format"))) || !action || !["show", "on", "off", "local", "rebuild"].includes(action)) throw new Error(USAGE);
    const view = action === "show" ? await tasteView(collectionsDir, format)
      : await updateTaste(collectionsDir, action === "rebuild" || action === "local" ? { action } : { action: "toggle", enabled: action === "on" }, undefined, format);
    console.log(JSON.stringify(view, null, 2));
    return;
  }
  if (argv.includes("--format") && (!opt("--format") || planFile || !execute)) {
    throw new Error("--format needs a value and applies only to --execute without --plan");
  }
  const sizes = argv.filter(a => a === "--resolution" || a.startsWith("--resolution="));
  if (sizes.length > 1) throw new Error("Specify --resolution only once");
  const requested = !sizes.length ? undefined : parseResolutionProfile(
    sizes[0] === "--resolution" ? opt("--resolution") ?? "" : sizes[0].slice("--resolution=".length)
  );
  const contents = argv.filter(a => a === "--content" || a.startsWith("--content="));
  if (contents.length > 1) throw new Error("Specify --content only once");
  const contentMode = parseContentMode(contents.length === 0 ? undefined :
    contents[0] === "--content" ? opt("--content") ?? "" : contents[0].slice("--content=".length));
  if (contents.length && (!execute || planFile)) throw new Error("--content applies only to new plans");
  const scenery = contentMode === "scenery";
  const enhanced = argv.includes("--enhanced");
  if ((enhanced && (!execute || planFile || (!scenery && directorMode() !== "freedom"))) || (argv.includes("--memory") && !enhanced)) throw new Error(USAGE);
  const t0 = Date.now();
  let codex: { director: string; seconds: number; tokens: unknown } | undefined;
  let plan;
  let generation;
  let planningId: string | undefined;
  if (planFile || !execute) {
    const file = resolve(planFile ?? join(root, "docs/examples/prompt-plan.sample.json"));
    ({ plan, generation } = await savedPlan(file));
    console.log(`Plan loaded from ${file}`);
  } else {
    console.log("Asking Codex for a plan (1 request)...");
    const director = scenery ? "freedom" : directorMode();
    const collectionFormat = resolveCollectionFormat(opt("--format"), director);
    if (scenery) sceneryFormat(collectionFormat);
    const taste = scenery ? {reason:"disabled",text:"",enabled:false} : await tasteContext(collectionsDir, collectionFormat, undefined, theme);
    const traces = join(root, "output/cli-planning");
    await mkdir(traces, { recursive: true });
    const trace = await mkdtemp(join(traces, Date.now().toString(36) + "-"));
    planningId = basename(trace);
    const snapshot = (planningSucceeded: boolean) => writeAtomic(join(trace, "taste-context.json"),
      JSON.stringify({ ...taste, planningSucceeded }, null, 2));
    await snapshot(false);
    console.log("Taste:", taste.reason, trace);
    let history = "";
    const memoryEnabled = director === "freedom" && (!enhanced || argv.includes("--memory"));
    if (memoryEnabled) {
      const recent = !scenery && theme && !enhanced && collectionFormat !== "thematic" ? [] : (await planningHistory(collectionsDir, MEMORY_LIMIT, undefined, contentMode)).collections;
      const memory = scenery ? sceneryMemory(recent) : await creativeMemory(collectionsDir, recent, theme, enhanced, collectionFormat === "thematic");
      await saveCreativeMemory(trace, memory);
      console.log("Creative memory:", trace);
      history = memory.text;
    }
    const r = await generatePlan({ contentMode, resolutionProfile:requested, enhanced, onContext: context => writeAtomic(join(trace, "planning-context.json"), JSON.stringify(context, null, 2)), director, collectionFormat, theme, history, preferences: taste.text, models: autoMix(frames) });
    await snapshot(true);
    plan = r.plan;
    codex = { director, seconds: r.ms / 1000, tokens: r.tokens };
    await writeAtomic(join(trace, "planning.json"), JSON.stringify({ ...codex,
      planningMode: enhanced ? "enhanced" : director, cleanFace: !scenery, poseMode: "free",
      personalization: { memoryEnabled, memoryApplied: !!history, tasteApplied: !!taste.text },
      skills: enhanced ? { ...skillVersion, available: true, ...(scenery ? {suppliedTopics:r.suppliedTopics} : {}), deliveredTopics: r.deliveredTopics ?? [] } : null,
    }, null, 2));
    console.log(`Codex: ${(r.ms / 1000).toFixed(1)}s, tokens: ${r.tokens ? JSON.stringify(r.tokens) : "n/a"}`);
  }
  console.log("\n" + summarize(plan) + "\n");

  const profile = requested ?? parseResolutionProfile(plan.resolutionProfile);
  plan.resolutionProfile = profile;
  const { width, height } = resolutions[profile];
  generation = { ...(generation ?? { theme:theme ?? null, imageModels:{ mode:"custom" as const, models:plan.frames.map(f=>f.model) }, composition:null }),
    contentMode:plan.contentMode, resolutionProfile:profile, width, height };
  const base = withResolution(await loadWorkflow(join(root, "workflows/anima-crimson-oath.api.json")), profile);
  console.log("Content:",parseContentMode(plan.contentMode));
  console.log("Resolution:", profile, width, height);
  const slug = slugify(plan.concept.title);
  const jobs = buildJobs(plan, base, slug, variations, generation?.pose?.catalogVersion);
  console.log("Queue: " + jobs.map((j) => `${j.file}:${j.model}`).join(" -> "));
  if (!execute) {
    console.log(`\nDry run OK (plan valid, ${jobs.length} jobs built). Use --execute for a real run.`);
    return;
  }

  const date = new Date().toISOString().slice(0, 10);
  const dir = join(collectionsDir, `${date}-${slug}-${planningId ?? Date.now().toString(36)}`);
  const client = new ComfyClient(process.env.COMFY_URL ?? "http://127.0.0.1:8188");
  const m = await runCollection({ plan, jobs, dir, client, codex, generation, log: console.log });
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
