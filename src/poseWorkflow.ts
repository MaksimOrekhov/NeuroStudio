import { isDeepStrictEqual } from "node:util";
import { MODELS, type Graph, type ComfyClient } from "./comfy.ts";
import { adapters, digest, mapFile, type Snapshot, type Prepared } from "./poseControl.ts";
import { profiles } from "../web/src/poses/core.ts";
import { model, type Control } from "../web/src/poses/control.ts";

export const node = "AnimaLLLiteApply_sdscripts";
export function poseBase(graph: Graph, profile: Control["profile"],native=false) {
  const g = structuredClone(graph);
  const [width, height] = profiles[profile][native?"output":"control"];
  delete g["91"];
  g["90:74"].inputs = { width, height, batch_size: 1 };
  return g;
}
export function attach(graph: Graph, s: Snapshot) {
  const g = poseBase(graph, s.profile,s.native);
  if (g.apply || g.map || !isDeepStrictEqual(g["90:76"].inputs.model, ["90:84", 0]))
    throw Error("Несовместимый вход модели NS-033");
  g.map = { class_type: "LoadImage", inputs: { image: s.image } };
  g.apply = {
    class_type: node, inputs: {
      model: ["90:84", 0], lllite_name: s.adapter, image: ["map", 0],
      strength: 1, start_percent: 0, end_percent: 1, preserve_wrapper: true
    }
  };
  g["90:76"].inputs.model = ["apply", 0];
  verifyGraph(g, s);
  return g;
}
export function verifyGraph(g: Graph, s: Snapshot) {
  const eq = isDeepStrictEqual;
  const k = g["90:76"].inputs;
  const size = profiles[s.profile][s.native?"output":"control"];
  if (!eq(s.size, size) || !["portrait", "landscape","desktop","mobile"].includes(s.profile) || (s.native && !["mobile","desktop"].includes(s.profile)) ||
    !eq(g["90:74"].inputs, { width: size[0], height: size[1], batch_size: 1 }) ||
    !eq(k.latent_image, ["90:74", 0]) || !eq(k.model, ["apply", 0]) ||
    !eq(g.map, { class_type: "LoadImage", inputs: { image: s.image } }) ||
    !eq(g.apply, {
      class_type: node, inputs: {
        model: ["90:84", 0], lllite_name: adapters[s.method], image: ["map", 0],
        strength: 1, start_percent: 0, end_percent: 1, preserve_wrapper: true
      }
    }) ||
    !adapters[s.method] || s.adapter !== adapters[s.method] || s.strength !== 1 || s.start !== 0 || s.end !== 1 ||
    g["90:76"].class_type !== "KSampler" || g["90:74"].class_type !== "EmptyLatentImage" ||
    g["90:71"].inputs.clip_name !== "animij_s1_txt.safetensors" || g["90:72"].inputs.vae_name !== "qwen_image_vae.safetensors" ||
    !eq(k.positive, ["90:77", 0]) || !eq(k.negative, ["90:75", 0]) ||
    g["90:78"].inputs.unet_name !== MODELS[model] || g["90:89"].inputs.value !== false ||
    g["90:79"].inputs.value !== 35 || g["90:86"].inputs.value !== 4 ||
    !eq(k.steps, ["90:85", 0]) || !eq(k.cfg, ["90:87", 0]) ||
    [[84, 78], [85, 79], [87, 86]].some(([id, off]) => {
      const n = g["90:" + id];
      return n.class_type !== "ComfySwitchNode" || !eq(n.inputs.switch, ["90:89", 0]) || !eq(n.inputs.on_false, ["90:" + off, 0]);
    }) || k.sampler_name !== "er_sde" || k.scheduler !== "simple" || k.denoise !== 1)
    throw Error("Граф не соответствует NS-033");
}
type Client = Pick<ComfyClient, "download" | "checkDependencies"> & Partial<Pick<ComfyClient, "objectInfo" | "uploadImage">>;
export async function dependencies(client: Client, s: Snapshot) {
  const info = await client.objectInfo?.();
  for (const [cls, key, value] of [[node, "lllite_name", s.adapter], ["UNETLoader", "unet_name", MODELS[model]]]) {
    const input = info?.[cls]?.input;
    if (!input) throw Error("Отсутствует нода " + cls);
    const spec = input.required?.[key] ?? input.optional?.[key];
    const options = spec?.[0] === "COMBO" ? spec[1]?.options : spec?.[0];
    if (!Array.isArray(options) || !options.includes(value)) throw Error("Недоступен " + value);
  }
}
export async function upload(client: Client, item: Prepared) {
  const { png, snapshot: s } = item;
  const name = mapFile(s.sha);
  if (digest(png) !== s.sha || !client.uploadImage) throw Error("Невозможно передать карту");
  const file = await client.uploadImage(png, name, "");
  if (file.type !== "input" || file.subfolder || !/^[\w. ()-]+\.png$/.test(file.name) ||
    digest(await client.download({ filename: file.name, subfolder: "", type: "input" })) !== s.sha)
    throw Error("ComfyUI не подтвердил SHA-256 управляющей карты");
  s.image = file.name;
}
export async function checkJob(client: Client, g: Graph) {
  const errors = await client.checkDependencies(g);
  if (errors.length) throw Error("Проверьте зависимости ComfyUI. " + errors.join(", "));
}
