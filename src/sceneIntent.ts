// The planner resolves semantics in its normal response. Anchors are verbatim
// visual evidence, not opaque character IDs or a self-reported pass/fail.
export const shots = ["free", "full", "waist", "portrait"] as const;
export type Shot = typeof shots[number];
export interface Intent {
  expression?: "free" | "neutral" | "smiling"; // absent in saved NS-054 intents
  cast: string[];
  shot: Shot;
  excludeFull: boolean;
  alternating: boolean;
  longNeck: boolean;
}

export const intentSchema = {
  type: "object", additionalProperties: false,
  required: ["expression", "cast", "shot", "excludeFull", "alternating", "longNeck"],
  properties: {
    expression: { type: "string", enum: ["free", "neutral", "smiling"] },
    cast: { type: "array", minItems: 1, maxItems: 2, items: { type: "string" } },
    shot: { type: "string", enum: shots },
    excludeFull: { type: "boolean" },
    alternating: { type: "boolean" },
    longNeck: { type: "boolean" },
  },
};

export const intentInstructions = "Resolve the author's meaning per frame in intent before writing the positive. Apply global wishes unless locally overridden. A scene-specific shot overrides a global one. At equal scope an explicit shot size from the composition settings takes priority. Mutual gaze between subjects replaces viewer contact. Resolve negation separately for each trait across punctuation and alternatives. Preserve unrelated traits, ordinal scenes and explicit starting identity. Set expression to neutral when a smile is excluded, smiling when requested, otherwise free. This does not change cast or shot. For unspecified shot size use free. Use waist for waist-up, portrait for a requested portrait crop, full for head to toe. Set excludeFull only when forbidden. Set longNeck only with explicit affirmative authorization, never from a reference. Mark alternating throughout only for requested alternation, not simply separate images. In cast give one short distinctive English visual phrase per heroine, copied literally into the positive, stable and unique across recurring identities (e.g. hair or eye features). Do not use generic age or gender labels as identifiers. Preserve each identity through wardrobe changes.";

// A small independent check for explicit wording. Unknown constructions are
// left to the planner. A comma or line break need not terminate a negation.
export function clauses(text: string, complete: (part: string) => boolean) {
  // A soft separator can wrap an unfinished phrase. Join those fragments
  // before classifying polarity so a shot noun retains its complement.
  function unwrap(span: string) {
    const parts: string[] = [];
    let current = "";
    for (const fragment of span.split(/(?:[—–]|\s+-\s+|\r?\n)+/u)) {
      const next = fragment.trim();
      if (!next) continue;
      const dependent = /^(?:чтобы|что|that|or|или)\s/u.test(next)
        || (/^(?:и|and)\s+/u.test(next) && !complete(next))
        || /(?:^|\s)(?:был[аио]?|быть|be|were|are)$/u.test(current);
      if (current && complete(current) && !dependent) {
        parts.push(current);
        current = "";
      }
      current = current ? current + " " + next : next;
    }
    return [...parts, current];
  }

  return text.toLowerCase().replaceAll("’", "'")
    .split(/[.!?;]+|,\s*(?!\s*(?:чтобы|что|that|her |she ))|\s+(?:но|but|instead|rather than|а)\s+/u)
    .flatMap(unwrap)
    // Each new negator opens its own scope, leaving preceding cues intact.
    .flatMap(span => span.split(/\s+(?=(?:не|без|no|not|never|avoid|without|don't|exclude)\s)/u))
    .map(part => part.trim()).filter(Boolean).map(part => ({
      part, negative: /(?:^|[\s,])(?:не|без|никак\p{L}*|нет|no|not|never|avoid|without|don't|do not|isn't|exclude)(?=\s|$)/u.test(part),
    }));
}

const ordinals = [
  /перв|first/, /втор|second/, /трет|third/, /четв[её]рт|fourth/,
];
const marker = /(?:кадр|сцен[аеу]|frame|shot|scene)\s*#?№?(\d+)|(?:перв|втор|трет|четв[её]рт)\p{L}*\s+(?:кадр|сцен)\p{L}*|(?:first|second|third|fourth)\s+(?:frame|scene|shot)|(?:^|[,;.\n])\s*(?:в\s+)?(?:(?:втор|трет|четв[её]рт)\p{L}*|second|third|fourth)(?=[\s:—-])/giu;

export function scopeBrief(brief: string) {
  const markers = [...brief.matchAll(marker)];
  const global = brief.slice(0, markers[0]?.index ?? brief.length);
  const local: Record<number, string> = {};
  markers.forEach((m, i) => {
    const n = m[1] ? Number(m[1]) : ordinals.findIndex(re => re.test(m[0].toLowerCase())) + 1;
    const body = brief.slice(m.index! + m[0].length, markers[i+1]?.index ?? brief.length);
    local[n] = [local[n], body].filter(Boolean).join(". ");
  });
  return { global, local };
}

export function validIntent(value: unknown): value is Intent {
  const v = value as Intent;
  return !!v && (v.expression === undefined || ["free","neutral","smiling"].includes(v.expression)) && shots.includes(v.shot) && [v.alternating, v.excludeFull, v.longNeck].every(x => typeof x === "boolean")
    && Array.isArray(v.cast) && v.cast.length >= 1 && v.cast.length <= 2
    && v.cast.every(x => typeof x === "string" && x.trim() && !/^(?:adult woman|huge breast|large breasts|natural proportions|\d+ years old)$/i.test(x.trim()))
    && new Set(v.cast.map(x => x.trim().toLowerCase())).size === v.cast.length;
}
