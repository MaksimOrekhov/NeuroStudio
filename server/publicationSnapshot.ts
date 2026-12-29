import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { Changed, Stop } from "./publicationGuard.ts";
import { commandEnv, repository, runner } from "./publishing.ts";

export const catalogLimit = 32 * 1024 * 1024;
const git = promisify(execFile);
const digest = /^[a-f0-9]{40}$/;
const remote = "https://github.com/" + repository + ".git";
export const gitBlob = (bytes: Buffer) =>
  createHash("sha1")
    .update("blob " + bytes.length + "\0")
    .update(bytes)
    .digest("hex");

export type Snapshot = { text: string; blobs: Map<string, string> };
export type ReadSnapshot = (
  signal: AbortSignal,
  rev: string,
  catalog: string,
  paths: string[],
) => Promise<Snapshot>;

function checkSize(size: number) {
  if (!Number.isSafeInteger(size) || size <= 0) throw new Error("Invalid catalog length");
  if (size > catalogLimit)
    throw new Stop("Размер каталога превышает предел проверки 32 МиБ. Live не подтверждён.");
}

// Fetch one immutable commit without its media or history. Git lazily obtains only
// the catalog blob on cat-file -s. Never enumerate the repository via Trees API.
export function snapshotReader(origin = remote): ReadSnapshot {
  return async (signal, rev, catalog, paths) => {
    signal.throwIfAborted();
    if (
      !digest.test(rev) ||
      ![catalog, ...paths].every((p) => /^app\/[a-zA-Z0-9._/-]+$/.test(p) && !p.includes(".."))
    )
      throw new Changed("Некорректная ревизия или путь каталога.");
    const root = await mkdtemp(join(tmpdir(), "ns-live-"));
    const s = AbortSignal.any([signal, AbortSignal.timeout(90000)]);
    const run = runner(s);
    const command = (...args: string[]) => run("git", args, root, "github");
    try {
      await command("init", "--bare", "--quiet");
      await command("remote", "add", "origin", origin);
      await command(
        "fetch",
        "--quiet",
        "--depth=1",
        "--filter=blob:none",
        "--no-tags",
        "--no-recurse-submodules",
        "origin",
        rev,
      );
      const listing = await command(
        "--literal-pathspecs",
        "ls-tree",
        "-r",
        rev,
        "--",
        catalog,
        ...new Set(paths),
      );
      const blobs = new Map<string, string>();
      for (const row of listing.split("\n")) {
        const match = /^100644 blob ([a-f0-9]{40})\t(app\/[^\t\r\n]+)$/.exec(row);
        if (!match || blobs.has(match[2])) throw new Changed("Проверьте тип и путь файлов выпуска в Git.");
        blobs.set(match[2], match[1]);
      }
      const oid = blobs.get(catalog);
      if (!oid) throw new Changed("В указанном коммите нет каталога выпуска.");
      blobs.delete(catalog);
      const size = Number(await command("cat-file", "-s", oid));
      checkSize(size);
      // A binary pipe with an exact ceiling. No trim, Base64 or newline conversion.
      const { stdout } = await git("git", ["cat-file", "blob", oid], {
        cwd: root,
        env: commandEnv("git"),
        signal: s,
        timeout: 90000,
        windowsHide: true,
        encoding: "buffer",
        maxBuffer: size,
        killSignal: "SIGKILL",
      });
      s.throwIfAborted();
      if (stdout.length !== size || gitBlob(stdout) !== oid) throw new Error("Incomplete Git object");
      return { text: new TextDecoder("utf8", { fatal: true, ignoreBOM: true }).decode(stdout), blobs };
    } finally {
      await rm(root, { force: true, recursive: true, maxRetries: 4 });
    }
  };
}

// Count decoded HTTP bytes as well: Content-Length may be absent or refer to gzip.
export async function pagesJson(response: Response, signal: AbortSignal) {
  signal.throwIfAborted();
  const body = response.body?.getReader();
  if (!response.ok || !body) throw new Error("Missing Pages response");
  const cancel = () => {
    void body.cancel().catch(() => {});
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const decoder = new TextDecoder("utf8", { fatal: true, ignoreBOM: true });
    const chunks: string[] = [];
    let size = 0;
    for (;;) {
      const { value, done } = await body.read();
      signal.throwIfAborted();
      if (done) break;
      size += value.length;
      checkSize(size);
      chunks.push(decoder.decode(value, { stream: true }));
    }
    const length = response.headers.get("content-length");
    if (length !== null && !response.headers.has("content-encoding") && Number(length) !== size)
      throw new Error("Incomplete Pages response");
    chunks.push(decoder.decode());
    return JSON.parse(chunks.join(""));
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
  }
}
