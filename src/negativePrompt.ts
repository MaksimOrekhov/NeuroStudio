import { sceneryNegative } from "./scenery.ts";
import type { Graph } from "./comfy.ts";
import type { NegativeInput } from "./generationPreview.ts";

export const ANIMA_NEGATIVE = "worst quality, low quality, score_1, score_2, score_3, blurry, jpeg artifacts, sepia,bad hands,bad fingers,glowing eyes,censored, worst quality, low quality, displeasing, ugly, grainy, bad anatomy, jpeg artifacts, poorly drawn, signature, bad hands, mutated hands, missing fingers, fused fingers, too many fingers, fat belly,crossed hips,crossed legs, one leg forward, tilted head";

export function resolveNegative(policy?: "anima-034e", override?: string, contentMode?: import("./contentMode.ts").ContentMode) {
  if (contentMode === "scenery" && override === undefined) return {source:"scenery",text:sceneryNegative} as const;
  const source = override !== undefined ? (override === "" ? "empty" : "manual")
    : policy === "anima-034e" ? "standard" : "legacy";
  return {source, text:override ?? (policy === "anima-034e" ? ANIMA_NEGATIVE : "")} as const;
}

export type { NegativeInput } from "./generationPreview.ts";

export interface SavedNegative {
  contentMode?: import("./contentMode.ts").ContentMode;
  negativeOverride?: unknown;
  negativeSource?: unknown;
  negativeInput?: unknown;
  artRequirements?: { negativePolicy?: "anima-034e" };
  sourceVariant?: unknown;
}

// Before NS-064 repeats stored every resolved value as an override, even
// when it came from the standard or an absent policy. Its origin is lost.
export function repeatNegative(side: SavedNegative, repeated = false): NegativeInput {
  const override = typeof side.negativeOverride === "string" ? side.negativeOverride : undefined;
  const resolved = resolveNegative(side.artRequirements?.negativePolicy, override, side.contentMode);
  const marker = side.negativeSource;
  if (marker === undefined) {
    return override !== undefined && (repeated || side.sourceVariant != null)
      ? { source: "unknown", text: override } : resolved;
  }
  if (override !== undefined) return { text: override, source: marker === resolved.source ? resolved.source : "unknown" };
  if (typeof side.negativeInput === "string") {
    return { text: side.negativeInput, source: marker === "scenery" || marker === "standard" || marker === "legacy" ? marker : "unknown" };
  }
  return { text: resolved.text, source: marker === resolved.source ? resolved.source : "unknown" };
}

export interface NegativeState {
  samplers: number;
  encoders: number;
  textEnabled: boolean;
}

// Traverse API-format graph scopes, including embedded prompts. Never rewrite a
// positive branch. Unknown conditioning paths must stop before /prompt.
export function executablePrompt(source: Graph, explicitText = "") {
  const graph = structuredClone(source);
  const state: NegativeState = {
    samplers: 0,
    encoders: 0,
    textEnabled: !!explicitText.trim(),
  };
  const seen = new WeakSet<object>();
  function scan(value: unknown) {
    if (!value || typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    const scope = value as Graph;
    const nodes = Object.values(scope).filter(
      (n) => typeof n?.class_type === "string" && n.inputs,
    );
    const samplers = nodes.filter(
      (n) =>
        /^KSampler(?:Advanced)?$/.test(n.class_type) ||
        ("negative" in n.inputs &&
          "positive" in n.inputs &&
          /Guider|Sampler/.test(n.class_type)),
    );
    const encoders = new Set<string>();
    const visiting = new Set<string>();
    const fail = (): never => {
      throw new Error(
        "Не удалось проверить отрицательное conditioning. Проверьте связи KSampler и текстовых узлов.",
      );
    };
    function visit(link: unknown) {
      if (
        !Array.isArray(link) ||
        link.length !== 2 ||
        typeof link[0] !== "string"
      )
        return fail();
      const [id, port] = link;
      const node = scope[id];
      if (!node?.inputs || visiting.has(id)) return fail();
      visiting.add(id);
      const { inputs, class_type: name } = node;
      if (/^CLIPTextEncode/.test(name)) {
        const keys = Object.keys(inputs).filter((k) =>
          /^text(?:_[gl])?$/.test(k),
        );
        if (!keys.length) return fail();
        for (const key of keys) inputs[key] = explicitText;
        encoders.add(id);
      } else if (name === "ControlNetApplyAdvanced" && port === 1)
        visit(inputs.negative);
      else if (name === "Reroute") visit(inputs.input ?? inputs.value);
      else if (name.startsWith("Conditioning") || name === "ControlNetApply") {
        const keys = Object.keys(inputs).filter((k) =>
          /^conditioning($|_)/.test(k),
        );
        if (!keys.length) return fail();
        for (const k of keys) visit(inputs[k]);
      } else return fail();
      visiting.delete(id);
    }
    for (const node of samplers) visit(node.inputs.negative);
    // A shared encoder would silently erase part of the positive prompt.
    const positive = new Set<string>();
    function protect(link: unknown) {
      if (!Array.isArray(link) || typeof link[0] !== "string") return;
      const [id] = link;
      if (encoders.has(id)) return fail();
      if (positive.has(id)) return;
      positive.add(id);
      const n = scope[id];
      if (n?.inputs)
        for (const [k, v] of Object.entries(n.inputs))
          if (k !== "negative") protect(v);
    }
    for (const n of samplers) protect(n.inputs.positive);
    state.samplers += samplers.length;
    state.encoders += encoders.size;
    for (const child of Object.values(value)) scan(child);
  }
  scan(graph);
  return { graph, state };
}
