export interface DraftPick {
  frame: number;
  variant: number;
  sha256: string;
}

export interface ReleaseDraft {
  schema: 1;
  draftId: string;
  revision: number;
  collectionId: string;
  createdAt: string;
  updatedAt: string;
  manual: boolean;
  status: "empty" | "blocked" | "draft";
  approval: null;
  picks: DraftPick[];
  cover: number | null;
}

export interface DraftView {
  draft: ReleaseDraft;
  options: { frame: number; variant: number; image: string; best: boolean; stamp: number }[];
  problems: Record<number,string>;
}

export type DraftSummary = Pick<ReleaseDraft, "draftId" | "collectionId" | "updatedAt" | "status" | "revision"> & {
  count: number;
  broken?: boolean;
};
