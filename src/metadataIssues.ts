// Advisory only. Never change editorial copy or gate publication on similarity.
export function metadataIssues(title: string, description: string, works: { title: string; alt: string }[]) {
  const hints = new Set<string>();
  const normalize = (text: string) =>
    text
      .toLowerCase()
      .replace(/\b(the|and|a|an)\b/g, " ")
      .replace(/[^a-z0-9]+/g, " ")
      .trim()
      .replace(/\s*\d+$/, "")
      .trim();
  const names = [title, ...works.map((w) => w.title)].map(normalize);
  const alts = works.map((w) => normalize(w.alt));
  if (!description || description.trim().split(/\s+/).length < 7 || /^a study in\b/i.test(description))
    hints.add("Уточните описание выпуска");
  for (const [i, t] of names.entries()) {
    if (
      !t ||
      /^(untitled|wallpaper|test|image|photo|artwork|work|scene|collection|placeholder|draft)$/.test(t)
    )
      hints.add("Проверьте пустые или временные названия");
    if (!t) continue;
    const tokens = new Set(t.split(" "));
    if (
      names.slice(0, i).some((n) => {
        const other = new Set(n.split(" "));
        return (
          t === n || [...tokens].filter((x) => other.has(x)).length / Math.max(tokens.size, other.size) >= 0.8
        );
      })
    )
      hints.add("Есть похожие названия");
  }
  if (alts.some((a, i) => a && alts.indexOf(a) !== i)) hints.add("Повторяется Alt");
  if (alts.some((a, i) => !a || a === names[i + 1] || /visual weight|tones .*accents/.test(a)))
    hints.add("Опишите видимые детали вручную или через Vision");
  return [...hints];
}
