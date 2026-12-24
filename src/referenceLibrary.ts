import { randomInt } from "node:crypto";
import { readFile } from "node:fs/promises";
import { skillError } from "./animaSkill.ts";

export const libraryVersion = "1.1.0";

export async function sampleLibrary(seed = randomInt(2 ** 32)) {
  const data: Record<string, string[]> = JSON.parse(await readFile(new URL("../skills/anima/reference.json", import.meta.url), "utf8"));
  // Shuffle copies with a reproducible 32-bit LCG. Counts bound context, never the artwork.
  let state = seed;
  function pick(items: string[], count = 5) {
    if (!items?.length) throw new Error(skillError);
    const pool = [...new Set(items)];
    for (let i = pool.length - 1; i > 0; i--) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      const j = Math.floor((state / 2 ** 32) * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    return pool.slice(0, count);
  }
  const categories = {
    Appearance: pick(data.tags), Expressions: pick(data.expression), Fashion: pick(data.fashion),
    Poses: pick(data.pose), Viewpoints: pick(data.view), Composition: pick(data.composition, 3),
    Lighting: pick(data.light), Materials: pick(data.materials, 2), Gestures: pick(data.gesture, 2),
  };
  const text = ["Anima ideas for the whole batch. Adapt, combine or ignore freely. Invent your own alternatives. No required tags or sequence.",
    ...Object.entries(categories).map(([name, list]) => name + " — " + list.join(" / "))].join("\n");
  return { version: libraryVersion, seed, categories, count: Object.values(categories).flat().length, text };
}
