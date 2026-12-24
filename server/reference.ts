import sharp from "sharp";
import { REFERENCE_BYTES } from "../src/custom.ts";

/** Only browser data URLs. Decode fully, normalize orientation and drop EXIF before sending. */
export async function decodeReference(value: unknown): Promise<Buffer> {
  const match = typeof value === "string" && /^data:image\/(png|jpeg|webp);base64,/.exec(value);
  if (!match || typeof value !== "string") throw new Error("Ожидается PNG, JPEG или WebP");
  const encoded = value.slice(match[0].length);
  if (!encoded || encoded.length > Math.ceil(REFERENCE_BYTES / 3) * 4) throw new Error("Максимум 8 МБ");
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.length > REFERENCE_BYTES || bytes.toString("base64") !== encoded) throw new Error("Некорректные данные изображения");
  const image = sharp(bytes, { limitInputPixels: 32_000_000, failOn: "warning" });
  const info = await image.metadata();
  if (info.format !== match[1] || (info.pages ?? 1) !== 1) throw new Error("Неверный формат или анимация");
  return image.autoOrient().resize(2048, 2048, { fit: "inside", withoutEnlargement: true }).png().toBuffer();
}
