import type { ReleaseDraft } from "./releaseDraft";
import { choices, crop, effective, themeIssue, releaseFields, applicableFields, type Point } from "./releaseMetadata";

export interface Review {
  base: string;
  reviewId: string;
  bytes: number;
  assets: { url: string; bytes: number; sha256: string }[];
  frames: {
    id: number;
    crops: {
      ratio: string;
      x: number;
      y: number;
      width: number;
      height: number;
      clockRisk: boolean;
      undersized: boolean;
    }[];
  }[];
  entry: {
    release: {
      title: string;
      description: string;
      publishedAt: string;
      theme: string;
      themes?: string[];
      cover: number;
      swatches: string[];
    };
    works: {
      id: number;
      title: string;
      alt: string;
      tags: string[];
      palette: string[];
      hair?: string;
      content?: "scenery";
      light: string;
      portrait: string;
      landscape: string;
      variants: { download: { width: number; height: number } };
    }[];
  };
  preview: { url: string; release: string; expiresAt: string };
}
export function validDate(s: unknown): s is string {
  return (
    typeof s === "string" &&
    /^\d{4}-\d\d-\d\d$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s
  );
}
export function issues(d: ReleaseDraft) {
  const out: { target: number; field: string; message: string }[] = [];
  const m = d.metadata,
    c = m?.contract?.catalog;
  if (!c) out.push({ target: 0, field: "", message: "Проверьте подключение к сайту и повторите подготовку" });
  if (!validDate(d.publishedAt)) out.push({ target: 0, field: "date", message: "Укажите дату" });
  if (!d.picks.some((p) => p.frame === d.cover))
    out.push({ target: 0, field: "cover", message: "Выберите обложку" });
  for (const target of [0, ...d.picks.map((p) => p.frame)]) {
    const fields = target ? m?.works[target]?.fields : m?.fields;
    for (const field of target ? applicableFields(d.contentMode) : releaseFields) {
      const v = effective(fields?.[field]),
        allowed = choices(c, field);
      if (field === "theme") {
        const theme = fields?.theme;
        const message = theme?.local !== undefined && theme.manual === undefined && theme.vision === undefined
          ? "Источник тем неизвестен. Повторите подготовку выпуска."
          : themeIssue(v,c);
        if (message) out.push({target,field,message});
        continue;
      }
      if (!v?.length || (allowed && ![v].flat().every((item) => allowed.includes(String(item)))))
        out.push({ target, field, message: v?.length ? "Вне каталога" : "Заполните поле" });
      else if(fields?.[field]?.stale) out.push({target,field,message:"Проверьте правку после замены кадра"});
    }
  }
  if (d.contentMode==="scenery" && c?.mobileScenery?.capability !== "mobile.scenery.v1") out.push({target:0,field:"",message:"Сайт требует цвет волос для Mobile. Публикация локаций пока недоступна."});
  return out;
}

// Match NDV mediaLimits.downloadSize with the v1 derivative limits.
export function downloadSize(width: number, height: number, ratios: number[]) {
  const edge = Math.max(width, height);
  const size = (n: number) => ({
    width: Math.max(1, Math.round((width * n) / edge)),
    height: Math.max(1, Math.round((height * n) / edge)),
  });
  let lo = 1,
    hi = edge;
  while (lo < hi) {
    const n = Math.ceil((lo + hi) / 2),
      s = size(n);
    if (
      s.width * s.height > 16e6 ||
      ratios.some((t) => {
        const r = crop(s.width, s.height, 9 / t, [0.5, 0.5], true);
        return Math.max(r.width, r.height) > 8192 || r.width * r.height > 12e6;
      })
    )
      hi = n - 1;
    else lo = n;
  }
  return size(lo);
}
export const unit = (n: number) => Math.round(Math.max(0, Math.min(1, n)) * 100) / 100;

// Invert initialFrame (portrait) or CSS object-position (landscape).
export function pan(
  width: number,
  height: number,
  ratio: number,
  start: Point,
  delta: Point,
  portrait: boolean,
): Point {
  const rect = crop(width, height, ratio, start, portrait);
  const axis = (length: number, visible: number, offset: number, i: 0 | 1) => {
    if (length === visible || !delta[i]) return start[i];
    const pos = Math.max(0, Math.min(length - visible, offset - delta[i] * visible));
    return unit(portrait ? (pos + visible * (i === 0 ? 0.5 : 0.36)) / length : pos / (length - visible));
  };
  return [axis(width, rect.width, rect.x, 0), axis(height, rect.height, rect.y, 1)];
}
