/** Private source proof. It must not be copied to the public Mobile request. */
export interface PremiumSource {
  profile: "gentle" | "balanced";
  file: string;
  sourceSha256: string;
  sourceWidth: number;
  sourceHeight: number;
  width: number;
  height: number;
  seed: number;
  model: "crimson-oath-v03";
}

export interface DraftPick {
  frame: number;
  variant: number;
  sha256: string;
  premium?: PremiumSource;
}

export type Privacy = "public" | "private" | "unknown";
export interface PendingBest {
  frame: number;
  variant: number;
  reason: "missing" | "damaged" | "unavailable";
}

export interface ReleaseDraft {
  contentMode?: "character" | "scenery";
  metadata?: import("./releaseMetadata").Metadata;
  coverPinned?:boolean;
  coverSource?: "manual" | "vision" | "local";
  schema: 1;
  draftId: string;
  revision: number;
  collectionId: string;
  createdAt: string;
  updatedAt: string;
  manual: boolean;
  privacy: Privacy;
  pendingBest: PendingBest[];
  status: "empty" | "blocked" | "draft";
  publishedAt?:string;
  approval: null | {
    mode?:"manual"|"auto"; assignmentHash?:string;
    repository:string; base:string; reviewId:string; content:string;
    revision:number; at:string; rights:true; publicOnly:true;
  };
  picks: DraftPick[];
  cover: number | null;
}

export interface DraftView {
  publicationId?: string;
  changes?: string[];
  review?: import("./releaseReview").Review;
  draft: ReleaseDraft;
  options: { frame: number; variant: number; image: string; best: boolean; stamp: number; profile?: PremiumSource["profile"] | "invalid" }[];
  problems: Record<number,string>;
}

export type DraftSummary = Pick<ReleaseDraft, "draftId" | "collectionId" | "updatedAt" | "status" | "revision"> & {
  count: number;
  locked?:boolean;
  broken?: boolean;
};
