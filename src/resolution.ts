export const resolutions = {
  standard: { name: "Стандарт", width: 1440, height: 2176 },
  wallpaper: { name: "Mobile", width: 1440, height: 2560 },
  desktop: { name: "Desktop", width: 2560, height: 1440 },
} as const;

export type ResolutionProfile = keyof typeof resolutions;

export function isResolutionProfile(value: unknown): value is ResolutionProfile {
  return typeof value === "string" && Object.hasOwn(resolutions, value);
}

export function parseResolutionProfile(value: unknown): ResolutionProfile {
  if (value === undefined) return "standard";
  if (isResolutionProfile(value)) return value;
  throw new Error("resolutionProfile must be " + Object.keys(resolutions).join(", "));
}

export function sizeLabel([width, height]: readonly number[]) {
  const match = Object.values(resolutions).find(r => r.width === width && r.height === height);
  return (match ? match.name + " · " : "") + width + " × " + height;
}

export function isLandscape(meta?: { resolutionProfile?: ResolutionProfile; width?: number; height?: number }) {
  return meta?.resolutionProfile === "desktop" ||
    (!!meta?.width && !!meta.height && meta.width > meta.height);
}

// Pre-profile collections can lack dimensions. The server still validates their actual PNG.
export function desktopSourceCandidate(meta?: Parameters<typeof isLandscape>[0]) {
  return isLandscape(meta) && (!meta?.width || meta.width === resolutions.desktop.width)
    && (!meta?.height || meta.height === resolutions.desktop.height);
}

export const desktopPublishingNotice = "Горизонтальные работы пока нельзя добавить в мобильный выпуск. Оригиналы можно скачать.";
