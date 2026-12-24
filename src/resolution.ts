export type ResolutionProfile = "standard" | "wallpaper";

export function parseResolutionProfile(value: unknown): ResolutionProfile {
  if (value === undefined || value === "standard") return "standard";
  if (value === "wallpaper") return value;
  throw new Error("resolutionProfile must be standard or wallpaper");
}
