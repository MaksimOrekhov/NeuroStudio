import { FIELDS, type Graph } from "../src/comfy.ts";
import type { NegativeInput } from "../src/negativePrompt.ts";

// Only read the connected input of the saved sampler. A detached encoder
// or a plan cannot prove which text was used.
export function promptInput(graph: Graph, key: "positive" | "negative", samplerId = FIELDS.seed.node): string | undefined {
  const sampler = graph[samplerId];
  if (sampler?.class_type !== FIELDS.seed.cls) return;
  const link = sampler.inputs?.[key];
  if (!Array.isArray(link) || link.length !== 2 || typeof link[0] !== "string" || link[1] !== 0) return;
  const encoder = graph[link[0]];
  if (encoder?.class_type !== FIELDS[key].cls) return;
  const text = encoder.inputs?.[FIELDS[key].input];
  return typeof text === "string" ? text : undefined;
}

export function negativeHistory(graph: Graph, repeat: NegativeInput, samplerId = FIELDS.seed.node): NegativeInput | undefined {
  const text = promptInput(graph, "negative", samplerId);
  // A mismatch invalidates the provenance. Matching content alone never establishes it.
  if (text !== undefined) return { text, source: text === repeat.text ? repeat.source : "unknown" };
}
