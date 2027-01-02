import { publishingPremium } from "./desktopProtocol.ts";
import { gitBlob } from "./publicationSnapshot.ts";
export { gitBlob } from "./publicationSnapshot.ts";
import { realpath, readFile, writeFile, mkdtemp, rm, lstat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual as same } from "node:util";
import type { DesktopAssignment, DesktopDraft, DesktopReview } from "../src/desktopEdition.ts";
import { projectRelease, prepareEdition, type Package } from "./desktopEdition.ts";
import { type DesktopStore, DesktopError } from "./desktopExport.ts";
import { checkout, runner, repository } from "./publishing.ts";
import { Changed, MainChanged, hash } from "./publicationGuard.ts";
import { main } from "./releaseReview.ts";
import type { Job } from "./publication.ts";
import {
  assets,
  catalogPath,
  checkDesktop,
  desktopCommand,
  requireMatch,
  serialize,
  verifyAssignment,
  type Catalog,
} from "./desktopProtocol.ts";

export type DesktopReceipt = {
  draft: DesktopDraft;
  sources: DesktopReview["sources"];
  manifest: string;
  result: DesktopAssignment;
};
export type DesktopProof = {
  desktop: true;
  sha: string;
  files: string[];
  addedCatalog: boolean;
};
export class ExistingEdition extends Changed {}
export const keyFor = (id: string) => "desktop:" + id;

async function commit(
  tree: string,
  result: DesktopAssignment,
  addedCatalog: boolean,
  s: AbortSignal,
): Promise<DesktopProof> {
  const git = (...args: string[]) =>
    runner(s)("git", ["-c", "core.autocrlf=false", ...args], tree, "workspace");
  const expected = new Map(
    result.paths.map((p) => ["app/" + p, p === catalogPath ? result.catalogSha256 : p.slice(-68, -4)]),
  );
  const pending = (await git("status", "--porcelain", "--untracked-files=all")).split(/\r?\n/);
  const files = pending.map((line) => line.replace(/^\s*(?:M|\?\?) /, ""));
  const catalog = "app/" + catalogPath;
  requireMatch(
    files.includes(catalog) && files.every((f) => expected.has(f)),
    "В checkout обнаружены посторонние изменения.",
  );
  const blobs = new Map<string, string>();
  for (const [path, digest] of expected) {
    const file = join(tree, path);
    requireMatch((await lstat(file)).isFile());
    const bytes = await readFile(file);
    requireMatch(hash(bytes) === digest, "Содержимое каталога или публичного PNG изменилось.");
    blobs.set(path, gitBlob(bytes));
  }
  await git("add", "--", ...files);
  const changes = files.map((f) => (f === catalog && !addedCatalog ? "M" : "A") + "\t" + f).sort();
  const diff = async (...args: string[]) =>
    (await git("diff", "--name-status", "--no-renames", ...args)).split(/\r?\n/).sort();
  requireMatch(same(await diff("--cached"), changes));
  await git(
    "-c",
    "user.name=NeuroStudio",
    "-c",
    "user.email=neurostudio@users.noreply.github.com",
    "-c",
    "commit.gpgSign=false",
    "commit",
    "-m",
    "Publish reviewed Desktop edition",
  );
  const sha = await git("rev-parse", "HEAD");
  requireMatch(
    /^[a-f0-9]{40}$/.test(sha) &&
      (await git("rev-list", "--parents", "-n", "1", sha)) === sha + " " + result.base &&
      same(await diff(result.base, sha), changes) &&
      !(await git("status", "--porcelain")),
  );
  const objects = (await git("ls-tree", "-r", sha, "--", ...expected.keys())).split(/\r?\n/);
  requireMatch(
    same(objects.sort(), [...blobs].map(([f, h]) => "100644 blob " + h + "\t" + f).sort()),
    "Файлы коммита отличаются от проверенных.",
  );
  return { desktop: true, sha, files: [catalog, ...files.filter((f) => f !== catalog)], addedCatalog };
}

export function previewValid(p: NonNullable<DesktopReview["site"]>["preview"]) {
  const ttl = Date.parse(p?.expiresAt) - Date.now();
  return (
    ttl > 0 &&
    ttl <= 600000 &&
    /^http:\/\/127\.0\.0\.1:\d{1,5}\/[0-9a-f]{48}\/$/.test(p.url) &&
    p.release === p.url + "#/desktop"
  );
}

export class DesktopBridge {
  constructor(
    readonly store: DesktopStore,
    readonly batches: string,
    readonly current = main,
    private obtain = checkout,
  ) {}
  private async open(base: string, p: Package, s: AbortSignal) {
    const root = await mkdtemp(join(await realpath(tmpdir()), "ns-desktop-"));
    const cleanup = () => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    try {
      const { app, workspace } = await this.obtain(root, base, runner(s));
      const tree = join(app, "..");
      const git = (...args: string[]) => runner(s)("git", args, tree, "workspace");
      requireMatch((await git("rev-parse", "HEAD")) === base && !(await git("status", "--porcelain")));
      const cli = (op: string, fields = {}) => desktopCommand(app, workspace, op, s, fields,p.edition.version);
      const contract = checkDesktop((await cli("capabilities")).data,p.edition.version);
      const availableThemes = "releaseMetadata" in contract ? contract.releaseMetadata.themes : undefined;
      projectRelease(p, availableThemes);
      const status = (await cli("status")).data;
      const raw = await readFile(join(app, catalogPath), "utf8").catch((e) => {
        if (e.code !== "ENOENT") throw e;
      });
      const catalog: Catalog = raw ? JSON.parse(raw) : { schemaVersion: 1, revision: "0", editions: [] };
      requireMatch(
        status.base === base &&
          status.localOnly === true &&
          catalog.schemaVersion === 1 &&
          status.revision === catalog.revision &&
          status.catalogSha256 === hash(serialize(catalog)) &&
          same(
            status.releases,
            catalog.editions.map((e) => e.release.id),
          ),
      );
      const manifest = serialize(p.edition);
      await writeFile(join(workspace, "edition.json"), manifest, { flag: "wx", mode: 0o600 });
      for (const [file, data] of p.files)
        await writeFile(join(workspace, file), data, { flag: "wx", mode: 0o600 });
      const result: DesktopAssignment = (await cli("prepare")).data;
      const { existing } = verifyAssignment(result, base, manifest, catalog);
      const validate = async () => requireMatch(same((await cli("validate")).data, result));
      return {
        tree,
        workspace,
        app,
        manifest,
        cli,
        result,
        validate,
        existing,
        availableThemes,
        addedCatalog: raw === undefined,
        cleanup,
      };
    } catch (e) {
      await cleanup();
      throw e;
    }
  }

  async preview(base: string, p: Package, s: AbortSignal) {
    const session = await this.open(base, p, s);
    let child: Awaited<ReturnType<typeof desktopCommand>> | undefined;
    try {
      child = await session.cli("review", { preview: true });
      const { preview, ...result } = child.data;
      requireMatch(same(result, session.result) && previewValid(preview));
      await session.validate();
      const { stop, closed, alive } = child;
      const timer = setTimeout(stop, Date.parse(preview.expiresAt) - Date.now()).unref();
      const disposed = closed
        .then(async () => {
          clearTimeout(timer);
          await session.cleanup();
        })
        .catch(() => {});
      return {
        preview,
        result: session.result,
        availableThemes: session.availableThemes,
        alive,
        stop,
        disposed,
        validate: (signal: AbortSignal) =>
          desktopCommand(session.app, session.workspace, "validate", signal,{},p.edition.version).then((r) =>
            requireMatch(same(r.data, session.result), "Манифест или файлы проверки изменились."),
          ),
      };
    } catch (e) {
      child?.stop();
      await session.cleanup();
      throw e;
    }
  }

  async check(j: Job, s: AbortSignal) {
    const a = j.approval,
      receipt = j.desktop!;
    const { draft, sources, result, manifest } = receipt;
    requireMatch(
      j.draftId === keyFor(draft.id) &&
        j.mode === "manual" &&
        a.mode === j.mode &&
        a.repository === repository &&
        a.publicOnly === true &&
        a.rights === true &&
        a.revision === draft.revision &&
        a.base === result.base &&
        a.reviewId === result.reviewId &&
        a.assignmentHash === hash(j.assignment) &&
        JSON.stringify(result) === j.assignment &&
        a.content === hash(JSON.stringify(receipt)),
      "Подтверждение Desktop изменилось.",
    );
    if ((await this.current(s)) !== a.base)
      throw new MainChanged("Изменилась main. Подтвердите обновлённый выпуск.");
    try {
      const p = await prepareEdition(this.store, this.batches, draft, s, { sources });
      const {description, themes} = result.entry.release;
      if (description || themes) projectRelease(p, themes ?? []);
      requireMatch(
        same(p.sources, sources) && serialize(p.edition) === manifest,
        "Изменились Best, состав или файлы Desktop. Повторите проверку.",
      );
      return p;
    } catch (e) {
      if (e instanceof DesktopError) throw new Changed(e.message);
      throw e;
    }
  }

  async activate(
    j: Job,
    s: AbortSignal,
    guard: () => Promise<void>,
    send: (tree: string, proof: DesktopProof) => Promise<void>,
    beforeActivate?: () => void,
  ) {
    const checked=await this.check(j,s);
    requireMatch(checked.edition.version === 1 || (publishingPremium() && j.desktop!.result.mode === "publish" && j.desktop!.result.dryRun === false));
    const session = await this.open(j.approval.base, checked, s);
    try {
      const { result, tree, existing } = session;
      requireMatch(same(result, j.desktop!.result) && session.manifest === j.desktop!.manifest);
      await session.validate();
      await this.check(j, s);
      await guard();
      if (checked.edition.version === 2) {
        requireMatch(beforeActivate);
        await session.validate();
        s.throwIfAborted();
        beforeActivate();
      }
      const { state, ...actual } = (
        await session.cli("activate", { base: result.base, approval: "APPROVE-" + result.reviewId })
      ).data;
      requireMatch(same(actual, result) && state === (existing ? "existing" : "activated"));
      if (existing) {
        requireMatch(hash(await readFile(join(session.app, catalogPath))) === result.catalogSha256);
        for (const f of assets(result.entry))
          requireMatch(hash(await readFile(join(session.app, "desktop", f.path))) === f.sha256);
        throw new ExistingEdition(
          "Точный выпуск уже присутствует в main. Новый PR не нужен. Live не подтверждён.",
        );
      }
      const proof = await commit(tree, result, session.addedCatalog, s);
      await this.check(j, s);
      await guard();
      s.throwIfAborted();
      await send(tree, proof);
    } finally {
      await session.cleanup();
    }
  }
}
