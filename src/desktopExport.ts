export const formats = {
  qhd: { width: 2560, height: 1440, method: "original", label: "QHD Original" },
  fullHd: { width: 1920, height: 1080, method: "lanczos3", label: "Full HD" },
  ai: { width: 3840, height: 2160, method: "RealESRGAN_x4plus_anime_6B-x4-lanczos3", label: "4K AI Enhanced" },
  classic: { width: 3840, height: 2160, method: "lanczos3", label: "4K Classic" },
} as const;
export type Format = keyof typeof formats;
export interface DesktopFile {
  path: string;
  width: number;
  height: number;
  format: "png";
  bytes: number;
  sha256: string;
  method: "diffusion-premium" | (typeof formats)[Format]["method"];
  sourceSha256?: string;
}
export interface Prepared {
  media: DesktopFile;
  cached: boolean;
  ms: number;
  ref: string;
  peakRam?: number;
  peakVram?: number;
}
