import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import sharp from "sharp";
import { layout, profiles, resolve, validate, type Catalog, type Choice, type Scene, type View } from "../web/src/poses/core.ts";
import { atFrame, methodOf, type Control } from "../web/src/poses/control.ts";

export const enabled = () => process.env.NEUROSTUDIO_POSE_CONTROL === "1";
const root = new URL("../web/public/poses/", import.meta.url);
import {features} from "./features.ts";
const catalogs=new Map<string,Catalog>();
export function catalog(){
  const flags=features();
  const name=flags.refined?"refined.json":flags.catalog?"candidates.json":"catalog.json";
  if(!catalogs.has(name))catalogs.set(name,validate(JSON.parse(readFileSync(new URL(name,root),"utf8"))));
  return catalogs.get(name)!;
}
// Project only geometry the user has actually selected. Keep explicit compatible fields.
export function framing(c: Choice) {
  const { v } = resolve(catalog(), c)!;
  const { corners } = layout(v, c);
  if (corners.every(([x, y]) => x >= 0 && x <= 1 && y >= 0 && y <= 1)) return "full_body";
  const top = corners[0][1], bottom = corners[1][1];
  if (top < 0 || bottom <= 1) return;
  const fraction = (1 - top) / (bottom - top);
  return fraction < .4 ? "chest_up" : fraction < .53 ? "waist_up" : fraction < .67 ? "head_to_mid_thigh" : fraction < .82 ? "knee_up" : undefined;
}
export const digest = (data: Buffer) => createHash("sha256").update(data).digest("hex");
import {trialMethod} from "../web/src/poses/research.ts";
export const adapters = { rgb: "anima_3dpose_6200.safetensors", outline: "anima_3dpose_outline_7000.safetensors" };
export type Snapshot = Omit<Control, "rows" | "method"> & {
  scene: Scene & { choice: Choice }; family: string; method: keyof typeof adapters; adapter: string;
  strength: number; start: number; end: number; source: readonly number[]; size: readonly number[];
  /** Missing only on pre-R1 snapshots. Partial means an off-axis or unclassified crop. */
  framing?: NonNullable<ReturnType<typeof framing>> | "partial";
  sourceSha: string; sha: string; image: string;
};
export type Prepared = { snapshot: Snapshot; png: Buffer };
export const mapFile = (sha: string) => {
  if (!/^[a-f0-9]{64}$/.test(sha)) throw Error("Неверная подпись карты");
  return "pose-" + sha + ".png";
};
async function decode(data: Buffer, sha: string, size: readonly number[]) {
  if (digest(data) !== sha) throw Error("Контрольная сумма SHA-256 карты не совпадает.");
  const img = sharp(data, { limitInputPixels: 2560 * 1440 });
  const m = await img.metadata();
  if (m.format !== "png" || m.channels !== 3 || size[0] !== m.width || size[1] !== m.height)
    throw Error("Ожидалась трёхканальная PNG-карта " + size.join("×"));
  return img.raw().toBuffer();
}
// Sample pixel centres with the inverse of Composition's affine transform.
// Keep untouched pixels black, without compositing preview layers.
export async function transform(raw: Buffer, v: View, c: Choice, channels: 3 | 4 = 3,native=false) {
  const [width, height] = profiles[c.profile][native?"output":"control"];
  const [sw, sh] = profiles[v.default].control;
  const { point } = layout(v, c);
  const [x, y] = point(0, 0), [r, b] = point(1, 1);
  const data = Buffer.alloc(width * height * channels);
  let count = 0;
  for (let j = 0; j < height; j++) {
    const sy = Math.floor(((j + .5) / height - y) * sh / (b - y));
    if (sy < 0 || sy >= sh) continue;
    for (let i = 0; i < width; i++) {
      const sx = Math.floor(((i + .5) / width - x) * sw / (r - x));
      if (sx < 0 || sx >= sw) continue;
      const from = (sy * sw + sx) * channels, to = (j * width + i) * channels;
      let lit = 0;
      for (let k = 0; k < channels; k++) lit |= data[to + k] = raw[from + k];
      if (lit) count++;
    }
  }
  if (count < 100) throw Error("Силуэт вне кадра или карта пуста.");
  return sharp(data, { raw: { width, height, channels } }).png().toBuffer();
}
export async function prepareMaps(s: Control, check = () => { }, read = (name: string) => readFile(new URL(name, root))) {
  const cache = new Map<string, Buffer>();
  const result: Prepared[] = [];
  for (const [i, row] of s.rows.entries()) {
    check();
    try {
      const c = row.choice!, { v, p } = resolve(catalog(), c)!;
      const method = s.trial&&row.origin==="auto"?trialMethod(p.id,p.revision,v,s.profile,row.locked):methodOf(s);
      if(!method)throw Error("Ракурс не допущен к исследованию");
      const file = v.files[method], sourceSha = file.slice(0, 64);
      const source = profiles[v.default].control, size = profiles[s.profile][s.native?"output":"control"];
      const key = JSON.stringify([sourceSha, c]);
      let png = cache.get(key);
      if (!png) {
        png = await transform(await decode(await read(file), sourceSha, source), v, c,3,s.native);
        cache.set(key, png);
      }
      const sha = digest(png);
      const snapshot: Snapshot = {
        scene: { id: row.id, choice: structuredClone(c), locked: row.locked, origin: row.origin ?? "manual", ...(row.origin==="auto"?{selectionSeed:row.selectionSeed}:{}) }, family: p.category, framing: framing(c) ?? "partial",
        ...(s.native?{native:true}:{}), mode: s.mode, profile: s.profile, method, adapter: adapters[method], strength: 1, start: 0, end: 1, source, size, sourceSha, sha, image: mapFile(sha),
        ...(s.mode !== "manual" || row.origin==="auto" ? { algorithm: s.algorithm, seed: s.seed, repeats: s.repeats } : {})
      };
      result.push({ snapshot, png });
    } catch (e) { atFrame(i, "Ошибка управляющей карты. " + (e as Error).message); }
  }
  return result;
}
export async function restoreMap(dir: string, snapshot: Snapshot) {
  const png = await readFile(join(dir, mapFile(snapshot.sha)));
  await decode(png, snapshot.sha, snapshot.size);
  return { snapshot: structuredClone(snapshot), png };
}
