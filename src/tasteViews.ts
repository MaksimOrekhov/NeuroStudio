import type { TasteReason } from "./tasteSignals";

export interface TasteProfileView {
  axes: readonly {
    id: TasteReason;
    axis: string;
    label: string;
    confidence: string;
    scenes: number;
    sources: number;
    excluded: boolean;
  }[];
  explicit: readonly { id: string; text: string }[];
  selected: TasteReason[];
  counts: { images: number; rated: number; publish: number; defects: number };
  text: string;
}

export interface ExperimentPreview {
  profile: TasteProfileView;
  datasets: {
    experiment: string;
    rows: { number: string; rating: number | null; publish: boolean; comment: string }[];
  }[];
}
export interface TasteImportView extends ExperimentPreview {
  candidate?: ExperimentPreview;
}
