export const COLLECTION_FORMATS = ["free", "same-heroine", "thematic", "transformation"] as const;
export type CollectionFormat = (typeof COLLECTION_FORMATS)[number];

export function isCollectionFormat(value: unknown): value is CollectionFormat {
  return COLLECTION_FORMATS.some((format) => format === value);
}

export function resolveCollectionFormat(value: unknown, director: "classic" | "freedom"): CollectionFormat {
  if (value === undefined) return director === "classic" ? "same-heroine" : "free";
  if (!isCollectionFormat(value)) throw new Error("Invalid collectionFormat");
  if (director === "classic" && value !== "same-heroine") throw new Error("Classic requires same-heroine");
  return value;
}

export const FORMAT_DIRECTION: Record<CollectionFormat, string> = {
  free: "Decide how many distinct heroines appear across the collection and how closely the images relate visually.",
  "same-heroine": "Keep one recognizable heroine and a consistent look across the collection. Unless directed otherwise, use the shared concept to establish her adult age range, hair color, length and style, eyes, facial features, build, distinctive details, palette, key accessories and any fixed clothing. Repeat identifying cues consistently in each independent description. Distinguish reflected light from actual color. Explore different poses, viewpoints, compositions and expressions.",
  thematic: "Unite distinct heroines under one artistic concept. Invent it if no theme is given. Give each frame its own face, personality and fashion identity beyond cosmetic variations.",
  transformation: "Reimagine the same heroine in distinct artistic looks. Retain recognizable features as her styling and visual world change.",
};
