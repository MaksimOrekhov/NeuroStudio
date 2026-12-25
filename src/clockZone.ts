export interface Region {
  kind: "eye" | "face" | "accessory";
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const labels = { eye: "глаза", face: "лицо", accessory: "аксессуар" };
type Rect = { x: number; y: number; width: number; height: number };

/** Lock Preview uses a centered 9:41, 9.5% of frame height, line-height 1.1.
 * Chrome measured 1.56em in Studio and 1.607em on the site. */
export function clockWarning(
  regions: Region[] | undefined,
  width: number,
  height: number,
  frame: Rect,
  em = 1.61,
) {
  if (!regions?.length) return "Проверьте зону часов вручную";
  const half = (frame.height * 0.095 * em) / 2;
  const left = frame.width / 2 - half,
    right = frame.width / 2 + half;
  const top = frame.height * 0.11,
    bottom = frame.height * 0.2145;
  const hits = regions.filter(
    (b) =>
      b.left * width < frame.x + right &&
      b.right * width > frame.x + left &&
      b.top * height < frame.y + bottom &&
      b.bottom * height > frame.y + top,
  );
  if (!hits.length) return "";
  const fixed = hits.some(
    (b) =>
      b.left * width < right &&
      b.right * width > width - frame.width + left &&
      b.top * height < bottom &&
      b.bottom * height > height - frame.height + top,
  );
  const parts = Object.entries(labels)
    .filter(([key]) => hits.some((b) => b.kind === key))
    .map(([, label]) => label);
  return (
    "Часы могут перекрыть " +
    parts.join(", ") +
    (fixed ? " · при 1× сдвиг не устранит пересечение" : "")
  );
}
