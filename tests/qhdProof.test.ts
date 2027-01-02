import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { crc32 } from "node:zlib";
import sharp from "sharp";
import { MODELS, type Graph } from "../src/comfy.ts";
import { recover } from "../server/recovery.ts";
import { improve } from "../server/premium.ts";
import { provePremium, siteProof } from "../server/qhdProof.ts";

const digest = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
const file = "scene-01.png";
const node = (class_type: string, inputs: Graph[string]["inputs"]) => ({ class_type, inputs });
const first: Graph = {
  "46": node("SaveImage", { filename_prefix: "NeuroStudio/private/scene-01", images: ["90:73", 0] }),
  "90:71": node("CLIPLoader", { clip_name: "animij_s1_txt.safetensors", type: "stable_diffusion" }),
  "90:72": node("VAELoader", { vae_name: "qwen_image_vae.safetensors" }),
  "90:73": node("VAEDecode", { samples: ["90:76", 0], vae: ["90:72", 0] }),
  "90:74": node("EmptyLatentImage", { width: 1280, height: 720, batch_size: 1 }),
  "90:75": node("CLIPTextEncode", { text: "", clip: ["90:71", 0] }),
  "90:77": node("CLIPTextEncode", { text: "private", clip: ["90:71", 0] }),
  "90:78": node("UNETLoader", { unet_name: MODELS["crimson-oath-v03"] }),
  "90:76": node("KSampler", {
    latent_image: ["90:74", 0],
    model: ["90:78", 0],
    denoise: 1,
    seed: 1,
    positive: ["90:77", 0],
    negative: ["90:75", 0],
  }),
};
function complete(graph: Graph, id: string) {
  const key = graph.premium ? "premium" : "46";
  const prefix = String(graph[key].inputs.filename_prefix);
  const metadata = { kind: "image", width: graph.premium ? 2560 : 1280, height: graph.premium ? 1440 : 720 };
  const images = [
    { subfolder: dirname(prefix), filename: basename(prefix) + "_00001_.png", type: "output", metadata },
  ];
  const history = {
    status: { completed: true, status_str: "success" },
    prompt: [0, id, graph],
    outputs: { [key]: { images } },
  };
  return { images, history };
}
async function render(graph: Graph, upload?: string) {
  const executed = structuredClone(graph);
  if (upload) Object.assign(executed.source, { is_changed: [upload] });
  const data = Buffer.from("tEXtprompt\0" + JSON.stringify(executed));
  const chunk = Buffer.alloc(data.length + 8);
  chunk.writeUInt32BE(data.length - 4);
  data.copy(chunk, 4);
  chunk.writeUInt32BE(crc32(data), data.length + 4);
  const png = await sharp({
    create: { width: upload ? 2560 : 1280, height: upload ? 1440 : 720, channels: 3, background: "red" },
  })
    .png()
    .toBuffer();
  return Buffer.concat([png.subarray(0, 33), chunk, png.subarray(33)]);
}

for (const retry of [false, true])
  for (const profile of ["gentle", "balanced"] as const) {
    test(
      "QHD through actual operation journals, simulated ComfyUI · " + (retry ? "retry " : "") + profile,
      async (t) => {
        const folder = await mkdtemp(join(tmpdir(), "ns-qhd-"));
        t.after(() => rm(folder, { recursive: true }));
        for (const key of ["PREMIUM", "RECOVERY", "LOCAL_QUALITY", "SEMANTIC_QC"]) {
          const name = "NEUROSTUDIO_" + key,
            old = process.env[name];
          process.env[name] = key === "SEMANTIC_QC" ? "0" : "1";
          t.after(() => {
            if (old === undefined) delete process.env[name];
            else process.env[name] = old;
          });
        }
        const root = dirname(folder),
          id = basename(folder);
        const frame = {
          frame: 1,
          variant: 1,
          seed: 1,
          model: "crimson-oath-v03",
          png: file,
          status: "done",
          promptId: "original",
        };
        const { images, history } = complete(first, frame.promptId);
        const write = (name: string, value: unknown) => writeFile(join(folder, name), JSON.stringify(value));
        await write("collection.json", { frames: [frame], status: "done", concept: { title: "test" } });
        await write("scene-01.json", { ...frame, image: images[0], history, graph: first });
        const original = await render(first);
        const ancestor = retry ? original.subarray(0, -400) : original;
        await writeFile(join(folder, file), ancestor);
        let submitted: Graph = first,
          uploaded: string | undefined;
        const client = {
          async submit(g: Graph) {
            submitted = g;
            return g.premium ? "premium" : "retry";
          },
          async waitForImages(promptId: string) {
            return complete(submitted, promptId);
          },
          async download() {
            return render(submitted, uploaded);
          },
          async systemStats() {
            return { system: { comfyui_version: "test" }, devices: [{ vram_free: 2 ** 33 }] };
          },
          async uploadImage(bytes: Buffer, name: string, subfolder: string) {
            uploaded = digest(bytes);
            return { name, subfolder, type: "input" };
          },
          async checkDependencies() {
            return [];
          },
        };
        if (retry)
          await recover(
            client,
            folder,
            new Map([[file, { graph: first, sha: digest(ancestor), promptId: frame.promptId }]]),
            { mode: "failed", attempts: 1, budget: 1 },
            { remaining: 1 },
            [{ file, flags: [{ code: "decode" }] }],
            "desktop",
            () => {},
            async () => ({ file, flags: [] }),
          );
        const source = retry ? file + ".retry-1.png" : file;
        await improve(client, root, id, [source], () => {}, undefined, undefined, undefined, profile);
        const prove = () => provePremium(root, id, file, (retry ? "retry-1-" : "") + profile);
        const { proof, bytes } = await prove();
        assert.equal(proof.base.sha256, uploaded);
        assert.equal(proof.output.sha256, digest(bytes));
        const cleaned = await sharp(bytes).png().toBuffer();
        const p = await siteProof(proof, cleaned);
        assert.equal(p.retryOfSha256, retry ? digest(ancestor) : null);
        assert.equal(p.sourceKind, retry ? "retry" : "generated");
        assert.equal(p.pixelSha256, digest(await sharp(bytes).raw().toBuffer()));
        assert.equal(
          p.ownerApproval,
          digest(
            JSON.stringify([
              "desktop.premiumQhd.v1",
              p.sourceKind,
              uploaded,
              p.sourceGraphSha256,
              p.retryOfSha256,
              profile,
              p.refineGraphSha256,
              digest(bytes),
              digest(cleaned),
              p.pixelSha256,
            ]),
          ),
        );
        assert.doesNotMatch(JSON.stringify({ proof, p }), /scene-01|private|NeuroStudio|prompt/);
        const prefix = source + (profile === "gentle" ? ".gentle" : "") + ".premium";
        const record = JSON.parse(await readFile(join(folder, prefix + ".json"), "utf8"));
        const rejects = () => assert.rejects(prove(), /происхождение/);
        await write(prefix + ".json", {
          ...record,
          history: { ...record.history, prompt: [0, "other", record.graph] },
        });
        await rejects();
        const resized = await sharp(await readFile(join(folder, source)))
          .resize(2560, 1440)
          .png()
          .toBuffer();
        await write(prefix + ".json", { ...record, result: digest(resized) });
        await writeFile(join(folder, prefix + ".png"), resized);
        await rejects();
        const cropped = structuredClone(record);
        cropped.graph.double.inputs.crop = "center";
        cropped.history.prompt[2] = cropped.graph;
        const altered = await render(cropped.graph, uploaded);
        await write(prefix + ".json", { ...cropped, result: digest(altered) });
        await writeFile(join(folder, prefix + ".png"), altered);
        await rejects();
        await write(prefix + ".json", record);
        await writeFile(join(folder, prefix + ".png"), bytes);
        if (retry) {
          const journal = file + ".retry-1.json";
          const r = JSON.parse(await readFile(join(folder, journal), "utf8"));
          await write(journal, { ...r, originalId: "other" });
          await rejects();
          await write(journal, r);
        }
        await writeFile(
          join(folder, file),
          await render({ ...first, "46": node("SaveImage", { filename_prefix: "other" }) }),
        );
        await rejects();
      },
    );
  }
