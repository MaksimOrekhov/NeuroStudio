/** Explicit 0 overrides the legacy bundle. Negative policy and research require opt-in. */
export function features() {
  const bundle = process.env.NEUROSTUDIO_QUALITY === "1";
  const flag = (key:string, fallback=bundle) => {
    const value = process.env["NEUROSTUDIO_"+key];
    return value === undefined ? fallback : value === "1";
  };
  return {
    recovery: flag("RECOVERY",false), semantic: flag("SEMANTIC_QC",false),
    premium: flag("PREMIUM"), catalog: flag("POSE_CATALOG") || process.env.NEUROSTUDIO_POSE_CATALOG === "6",
    refined: process.env.NEUROSTUDIO_POSE_CATALOG === "6",
    wallpapers: flag("WALLPAPERS"), checks: flag("LOCAL_QUALITY"),
    statistics: flag("QUALITY_STATS"), reuse: flag("POSE_REUSE"),
    negative: flag("POSE_NEGATIVE",false), research: flag("RESEARCH",false)
  };
}
