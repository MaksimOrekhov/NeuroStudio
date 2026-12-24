export const directions = ["character", "cinematic", "auto"] as const;
export type ArtDirection = typeof directions[number];

export function isArtDirection(value: unknown): value is ArtDirection {
  return directions.some(d => value === d);
}

export const guidance: Record<ArtDirection, string> = {
  character: "Character Focus. Let the heroine command attention through beautiful eyes, expression, a readable feminine silhouette, bold fashion and sculpted light. An expressive posed image can stand on its own. Explore flattering angles and gestures freely. Favor a quiet studio, gradient, bokeh, soft blur or minimal thematic surroundings. Story and props are optional.",
  cinematic: "Cinematic. Feel free to explore rich settings, dramatic lighting, motion, interactions or visual storytelling when they enhance the heroine. A story is optional.",
  auto: "Choose the art direction yourself to suit the theme and collection format, from character studies to cinematic illustration.",
};
