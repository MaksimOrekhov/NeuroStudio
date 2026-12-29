export async function refreshPublishing(mode: "desktop" | "mobile", signal?: AbortSignal) {
  const settings = await (await fetch("/api/publishing", { signal })).json();
  const response = await fetch("/api/publishing/check", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path: settings.path }),
    signal,
  });
  const result = await response.json();
  const status = mode === "desktop" ? result.last?.desktop : result.last;
  if (!response.ok || !status?.data)
    throw Error(
      status?.message ||
        result.last?.message ||
        result.message ||
        "Проверьте папку сайта в настройках публикации.",
    );
}
