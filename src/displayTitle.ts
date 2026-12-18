/** Display only. Never change the original concept or its directory slug. */
export function titleOf(c: { titleRu?: string; title?: string; id?: string }, fallback = "Без темы"): string {
  for (const value of [c.titleRu, c.title, c.id]) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return fallback;
}
