import { readdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { TasteFinding } from "../src/tasteAnalysis.ts";

// Custom plans predate releasePrivacy. Allocation and outfit assignments are
// exclusive to orders. Any private evidence wins over a newer public marker.
export function privateSource(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return v.releasePrivacy === "private" || !!(v.private || v.customCollection || v.hasReference || v.reference)
    || v.allocation != null || Array.isArray(v.outfits) || privateSource(v.generation);
}

export async function* linkedBatches(dir:string, batches = join(dirname(resolve(dir)), "batches")) {
  const entries = await readdir(batches, {withFileTypes:true}).catch((e:NodeJS.ErrnoException) => {
    if (e.code === "ENOENT") return [];
    throw e;
  });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const batch = await readFile(join(batches,entry.name,"batch-plan.json"),"utf8")
      .then(s => JSON.parse(s)).catch(() => undefined);
    if (Array.isArray(batch?.collectionIds)) yield batch;
  }
}

// Never forward a compound claim when even one local citation is missing
// or private. Non-library observations (explicitly imported experiments)
// have named sources but no location. Keep stored versions intact.
export function usableFindings(findings: TasteFinding[], permitted: Set<string>, blocked = new Set<string>()) {
  return findings.filter(f => f.support?.length && [...f.support,...f.counter,...(f.otherEvidence ?? [])].every(c =>
    !!c.source && !blocked.has(c.source) && (!c.location ||
      (c.source === c.location.collection && permitted.has(c.location.collection)))));
}
