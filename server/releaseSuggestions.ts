import type { Catalog, WorkMeta } from "../src/releaseMetadata";

function tone(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const top = Math.max(r, g, b),
    span = top - Math.min(r, g, b);
  if (top < 42) return "Ink";
  if (span < 25) return top > 220 ? "Pearl" : top > 130 ? "Silver" : "Slate";
  const hue = top === r ? (g - b) / span : top === g ? 2 + (b - r) / span : 4 + (r - g) / span;
  return [
    "Crimson",
    "Amber",
    "Gold",
    "Lime",
    "Green",
    "Jade",
    "Teal",
    "Azure",
    "Blue",
    "Violet",
    "Magenta",
    "Rose",
  ][Math.round(hue * 2 + 12) % 12];
}

// Offline drafts describe only measurable properties. No subject inference.
export function localSuggestions(works: WorkMeta[], mode: "character" | "scenery", _catalog?: Catalog) {
  const names = new Set<string>(),
    alts = new Set<string>();
  let cover = 0,
    best = -Infinity;
  const items = works.map((w, i) => {
    const [main, accent] = [...new Set([...w.dominant, ...w.accents].map(tone))];
    const [x, y] = w.center;
    const position =
      x < 0.45
        ? "left of center"
        : x > 0.55
          ? "right of center"
          : y < 0.45
            ? "above center"
            : y > 0.55
              ? "below center"
              : "near the center";
    const score = w.dominant.length + w.accents.length - Math.hypot(x - 0.5, y - 0.5) - w.warnings.length;
    if (score > best) {
      best = score;
      cover = i;
    }
    const light = w.luminance ?? [];
    const span = Math.max(...light) - Math.min(...light);
    const brightest = light.indexOf(Math.max(...light));
    const direction = [
      "upper left",
      "top",
      "upper right",
      "left",
      "center",
      "right",
      "lower left",
      "bottom",
      "lower right",
    ][brightest];
    const colors = [...new Set([...w.accents, ...w.dominant].map(tone))].filter((c) => c !== main);
    const candidates = [
      accent ? main + " and " + accent : main + " Study",
      ...colors.slice(0, 2).map((c) => c + " against " + main),
    ];
    if (span > 35) candidates.push(main + " in Contrast", main + " Light");
    const title = candidates.find((t) => !names.has(t)) ?? "";
    if (title) names.add(title);
    let alt =
      main +
      " tones" +
      (accent ? " with " + accent.toLowerCase() + " accents" : "") +
      (span > 35 ? ", brightest toward the " + direction : ", visual weight " + position) +
      ".";
    if (alts.has(alt)) alt = "";
    if (alt) alts.add(alt);
    return { title, alt };
  });
  const colors = [...new Set(works.flatMap((w) => w.dominant.map(tone)))].slice(0, 3);
  return {
    works: items,
    title: colors.length
      ? colors[0] +
        (mode === "character"
          ? works.length === 1
            ? " Portrait"
            : " Portraits"
          : works.length === 1
            ? " Horizon"
            : " Horizons")
      : "",
    description: colors.length ? "A study in " + colors.map((x) => x.toLowerCase()).join(", ") + "." : "",
    cover,
    coverReason: "По разнообразию палитры и положению визуального центра. Проверьте вручную.",
  };
}
