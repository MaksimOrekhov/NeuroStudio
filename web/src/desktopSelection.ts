import { automaticVariant } from "../../src/desktopEdition";
import type { Collection, Frame } from "./api";

type Source = Pick<Collection, "id" | "selections"> & {
  frames: Pick<Frame, "frame" | "variant" | "image">[];
};
type Option = { file: string; variant: number };
export interface DesktopRow {
  collectionId: string;
  frame: number;
  enabled: boolean;
  method: "ai" | "classic" | "off";
  options: Option[];
  automatic: Option;
  manual: string;
  readonly file: string;
}

/** Rebuild the automatic choice on open. Only an explicit override persists. */
export function desktopRows(c: Source, previous: DesktopRow[] = []): DesktopRow[] {
  const groups = new Map<number, Option[]>();
  for (const { frame, variant, image } of c.frames) {
    if (!image) continue;
    const options = groups.get(frame) ?? [];
    options.push({ file: image, variant });
    groups.set(frame, options);
  }
  return Array.from(groups, ([frame, options]): DesktopRow => {
    const old = previous.find(row => row.collectionId === c.id && row.frame === frame);
    return {
      collectionId: c.id, frame, options,
      enabled: old?.enabled ?? true,
      method: old?.method ?? "ai",
      automatic: automaticVariant(options, c.selections[frame]),
      manual: options.find(o => o.file === old?.manual)?.file ?? "",
      get file() { return this.manual || this.automatic.file; },
    };
  });
}
