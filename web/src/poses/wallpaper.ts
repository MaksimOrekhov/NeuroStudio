import { layout, profiles, type View, type Choice } from "./core";

type Side = "left" | "right" | "auto";
export type Screen = {
  ratio?: 16 | 19.5 | 20;
  clock?: "center" | "left" | "large" | "none";
  ink?: "white" | "dark";
  legacyMobile?: boolean;
  widgets?: boolean;
  icons?: Side;
  placement?: Side | "center";
  dock?: boolean;
  bottom?: number;
  side?: number;
  extraBottom?: number;
  pinned?: Partial<Record<"x" | "y" | "zoom", boolean>>;
};
type Rect = { left: number; top: number; right: number; bottom: number };
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(n, max));
const intersects = (a: Rect, b: Rect) => a.right > b.left && a.left < b.right && a.bottom > b.top && a.top < b.bottom;
export const percent = (n: number) => Math.round(n * 100) + "%";

// Coordinates in the uncropped target image. Guides and diagnostics use the same rectangles.
export function screenZones(c: Choice, screen: Screen = {}) {
  const mobile = c.profile === "mobile";
  const width = mobile ? 16 / (screen.ratio ?? 20) : 1;
  const edge = (1 - width) / 2;
  const clock = screen.clock ?? "center";
  const iconsRight = screen.icons === "right" || (screen.icons !== "left" && c.x < 0);
  const large = clock === "large";
  const clockBottom = large ? .28 : .20;
  const clockBox: Rect = {
    left: edge + width * (clock === "left" ? .04 : large ? .06 : .17),
    right: edge + width * (clock === "left" ? .60 : large ? .94 : .83),
    top: .055, bottom: clockBottom,
  };
  const widgetsBox: Rect = {
    left: edge + width * .10, right: edge + width * .90, top: clockBottom + .01, bottom: clockBottom + .064,
  };
  const bottom = mobile ? screen.legacyMobile ? .06 : .085 : clamp(screen.bottom ?? .08, .05, .08);
  const side = mobile ? screen.legacyMobile ? .015 : .05*width : clamp(screen.side ?? .04, .03, .05);
  const iconsBox: Rect = { left: iconsRight ? .80 : 0, right: iconsRight ? 1 : .20, top: 0, bottom: 1 - bottom };
  const reserve = clock === "none" ? .05 : (screen.widgets ? widgetsBox : clockBox).bottom + .02;
  const safe = {
    left: mobile ? edge + side : iconsRight ? side : iconsBox.right + .01,
    right: mobile ? 1 - edge - side : iconsRight ? iconsBox.left - .01 : 1 - side,
    top: mobile ? Math.max(c.top, reserve) : .055,
    bottom: 1 - bottom - .015 - clamp(screen.extraBottom ?? 0, 0, .1),
  };
  return { edge, width, safe, iconsBox, clockBox, widgetsBox, bottom, side };
}

function bounds(v: View, c: Choice): Rect {
  const [[x, top], [r, bottom]] = layout(v, c).corners;
  return { left: Math.min(x, r), right: Math.max(x, r), top, bottom };
}

// Fit the full figure on explicit request. Preserve the pinned axes even if a safe fit is impossible.
export function fitWallpaper(v: View, c: Choice, screen: Screen = {}): Choice {
  const next = { ...c };
  if (c.profile !== "mobile" && c.profile !== "desktop") return next;
  const mobile = c.profile === "mobile";
  const pins = screen.pinned ?? {};
  const automatic = screen.icons === "right" || (screen.icons !== "left" && c.x < 0) ? -.2 : .2;
  const desired = mobile || screen.placement === "center" ? 0 :
    screen.placement === "left" ? -.2 : screen.placement === "right" ? .2 : automatic;
  if (!pins.x) next.x = desired;
  if (!pins.y) next.y = 0;
  const { safe } = screenZones(next, screen);
  if (!pins.zoom) {
    const unit = bounds(v, { ...next, zoom: 1 });
    const width = (safe.right - safe.left) / (unit.right - unit.left);
    const height = (safe.bottom - safe.top) / (unit.bottom - unit.top);
    // Avoid enlarging a wide reclining figure until the silhouette fills every free pixel.
    next.zoom = Math.floor(clamp(Math.min(width, height), .4, 1.03) * 100) / 100;
  }
  const box = bounds(v, next);
  const dx = safe.left - box.left, maxDx = safe.right - box.right;
  const dy = safe.top - box.top, maxDy = safe.bottom - box.bottom;
  if (!pins.x) next.x = clamp(next.x + (dx > maxDx ? (dx + maxDx) / 2 : clamp(0, dx, maxDx)), -.8, .8);
  if (!pins.y) next.y = clamp(next.y + (mobile ? dy : (dy + maxDy) / 2), -1, 1);
  return next;
}

export function measureWallpaper(v: View, c: Choice, screen: Screen = {}) {
  const { point } = layout(v, c);
  const { edge, clockBox, widgetsBox, iconsBox, bottom, side } = screenZones(c, screen);
  const box = bounds(v, c);
  const points = Object.entries(v.projection.landmarks).map(([name, [x, y]]) => ({ name, pos: point(x, y) }));
  const [x, y] = points.find(p => p.name === "head")!.pos;
  const hands = points.filter(p => /^(wrist|finger)/.test(p.name));
  const feet = points.filter(p => p.name.startsWith("foot"));
  const [w, h] = profiles[c.profile].control;
  // The head landmark is at the neck. This envelope estimates the head, not actual eyes or hair.
  const size = .145 * Math.max(box.bottom - box.top, (box.right - box.left) * w / h);
  const half = .40 * size * h / w;
  const head = { left: x - half, right: x + half, top: y - size, bottom: y + size * .20 };
  const warnings: string[] = [];
  const closeup = c.profile==="mobile" && c.zoom>=1.45 && box.bottom>1 && head.bottom<1;
  if ((!closeup && (box.left < edge || box.right > 1 - edge || box.bottom > 1)) ||
      box.top < 0 || (closeup && (head.left<edge || head.right>1-edge))) warnings.push("Силуэт обрезан");
  if (!closeup && feet.some(({ pos: [x,y] }) => x < edge || x > 1 - edge || y > 1)) warnings.push("Стопы вне экрана");
  if (c.profile === "mobile") {
    if (screen.clock !== "none") {
      if (intersects(head, clockBox)) warnings.push("Голова в зоне часов");
      if (hands.some(({ pos: [x, y] }) => x >= clockBox.left && x <= clockBox.right && y >= clockBox.top && y <= clockBox.bottom))
        warnings.push("Кисть в зоне часов");
      if (screen.widgets && intersects(box, widgetsBox)) warnings.push("Проверьте виджеты");
    }
    if (box.top < .05) warnings.push("Верхние индикаторы");
    if (!closeup && box.bottom > 1 - bottom) warnings.push("Нижние элементы");
    if (!closeup && (box.left < edge+side-1e-8 || box.right > 1-edge-side+1e-8)) warnings.push("Малый боковой отступ");
  } else {
    if (intersects(box, iconsBox)) warnings.push("Силуэт в зоне значков");
    if (box.left < side - 1e-8 || box.right > 1 - side + 1e-8) warnings.push("Малый боковой отступ");
    if (box.bottom > 1 - bottom) warnings.push(screen.dock ? "Проверьте Dock" : "Силуэт у панели задач");
  }
  return {
    box, head, warnings, closeup,
    handTop: hands.length ? Math.min(...hands.map(p => p.pos[1])) : null,
    footBottom: feet.length ? Math.max(...feet.map(p => p.pos[1])) : null,
  };
}

// Fraction of samples meeting 3:1 contrast for large white or black digits.
// This only advises on the selected clock area and never rejects the image.
export function clockAdvice(rgba: Uint8ClampedArray) {
  const linear=(v:number)=>v<=10?v/3294.6:((v/255+.055)/1.055)**2.4;
  let light=0,dark=0,total=0;
  for(let i=0;i+3<rgba.length;i+=4) {
    if(rgba[i+3]<240) continue;
    const luminance=.2126*linear(rgba[i])+.7152*linear(rgba[i+1])+.0722*linear(rgba[i+2]);
    if(1.05/(luminance+.05)>=3) light++;
    if((luminance+.05)/.05>=3) dark++;
    total++;
  }
  if(total<64) return "Недостаточно данных";
  if(light/total>=.85 && dark/total>=.85) return "Подходят оба цвета часов";
  if(light/total>=.85) return "Подходит для белых часов";
  if(dark/total>=.85) return "Подходит для тёмных часов";
  return "Измените положение часов или фон";
}

// Fraction of visible screen occupied by the RGB control mask. Includes any rendered supports.
export function maskCoverage(rgba: Uint8ClampedArray, width: number, height: number, edge: number) {
  const start = Math.round(width * edge);
  let count = 0;
  for (let y = 0; y < height; y++) for (let x = start; x < width - start; x++) {
    const i = (y * width + x) * 4;
    if (rgba[i + 3] && Math.max(rgba[i], rgba[i + 1], rgba[i + 2]) > 12) count++;
  }
  return count / ((width - 2 * start) * height);
}
