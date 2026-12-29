import { snapshotReader } from "./publicationSnapshot.ts";
import { desktopActions, desktopLive } from "./desktopLive.ts";
import { createHash } from "node:crypto";
import { catalogDifference, validateEvidence } from "./releaseEvidence.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { isDeepStrictEqual as same } from "node:util";
import type { Review } from "../src/releaseReview.ts";
import { repository, runner, Failure } from "./publishing.ts";
import { Changed, Closed, MainChanged, Stop, hash } from "./publicationGuard.ts";
import type { Job, Evidence } from "./publication.ts";

const index = "app/src/content/published.json";
const remote = "https://github.com/" + repository + ".git";
const site = "https://maksimorekhov.github.io/neuro-dreams-verse/";
const sha = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{40}$/.test(v);
function ensure(ok: unknown, reason = "Состав выпуска изменился. Проверьте выпуск заново."): asserts ok {
  if (!ok) throw new Changed(reason);
}
export async function buildRelease(
  tree: string,
  folder: string,
  r: Review,
  draft: unknown,
  signal: AbortSignal,
): Promise<Evidence> {
  const run = runner(signal),
    app = join(tree, "app");
  const git = (...args: string[]) => run("git", args, tree, "workspace");
  const identity = await readFile(join(folder, "assignment.json"));
  ensure((await git("rev-parse", "HEAD")) === r.base && !(await git("status", "--porcelain")));
  for (const operation of ["prepare", "validate", "activate"]) {
    const extra = operation === "activate" ? { base: r.base, approval: "APPROVE-" + r.reviewId } : {};
    const result = JSON.parse(
      await run(
        process.execPath,
        ["--experimental-strip-types", "scripts/studio.mjs", folder],
        app,
        "cli",
        JSON.stringify({ version: 1, operation, draft, ...extra }),
      ),
    );
    const data = result.data;
    ensure(
      result.version === 1 &&
        result.ok === true &&
        data.base === r.base &&
        data.reviewId === r.reviewId &&
        same(data.entry, r.entry) &&
        same(data.assets, r.assets) &&
        same(identity, await readFile(join(folder, "assignment.json"))),
    );
  }
  const files = [index, ...r.assets.map((a) => "app/public/" + a.url.slice(2))];
  for (const [i, a] of r.assets.entries()) {
    const b = await readFile(join(tree, files[i + 1]));
    ensure(b.length === a.bytes && hash(b) === a.sha256);
  }
  await git("add", "--", ...files);
  const changes = (await git("diff", "--cached", "--name-status", "--no-renames")).split(/\r?\n/);
  ensure(same(changes.sort(), files.map((f, i) => (i ? "A" : "M") + "\t" + f).sort()));
  await git(
    "-c",
    "user.name=NeuroStudio",
    "-c",
    "user.email=neurostudio@users.noreply.github.com",
    "-c",
    "commit.gpgSign=false",
    "commit",
    "-m",
    "Publish reviewed gallery edition",
  );
  const expected = join(folder, "expected.json");
  await writeFile(expected, JSON.stringify({ entry: r.entry, assets: r.assets, base: r.base }), {
    mode: 0o600,
  });
  const report = JSON.parse(
    await run(
      process.execPath,
      ["--experimental-strip-types", "scripts/release-gate.mjs", r.base, expected],
      app,
      "cli",
    ),
  );
  const head = await git("rev-parse", "HEAD");
  ensure(
    sha(head) &&
      report.revision === head &&
      same(report.assets, r.assets) &&
      same(report.paths, [...files].sort()) &&
      (await git("rev-parse", "HEAD^")) === r.base,
  );
  ensure(
    report.links.length === r.entry.works.length + 1 &&
      report.links.every((x: string) => /^#\/(collections\/|wallpapers\?art=)[a-z0-9-]+$/.test(x)),
  );
  return { sha: head, entry: r.entry, assets: r.assets, routes: report.links, files };
}
type State = { pr?: number; head?: string; merged?: string; clean?: boolean };
type Live = { links?: string[]; message: string };
export class GitHub {
  protected snapshot = snapshotReader();
  protected async api(signal: AbortSignal, path: string, filter = ".", body?: object) {
    const args = [
      "api",
      "--hostname",
      "github.com",
      "repos/" + repository + path,
      "--jq",
      filter + " | @json",
    ];
    if (body) {
      ensure(path === "/pulls", "Разрешено только создание Pull Request.");
      args.push("-X", "POST", "--input", "-");
    }
    return JSON.parse(
      await runner(signal)("gh", args, tmpdir(), "github", body ? JSON.stringify(body) : undefined),
    );
  }
  async permissions(j: Job, s: AbortSignal) {
    if ((await this.api(s, "", ".permissions.push")) !== true) throw new Failure("rights");
    const main = await this.api(s, "/branches/main", "{sha:.commit.sha}");
    if (!sha(main.sha)) throw new Failure("github");
    if (main.sha !== j.approval.base)
      throw new MainChanged("Изменилась main. Сверьте новый предпросмотр и подтвердите выпуск заново.");
  }
  async push(tree: string, j: Job, s: AbortSignal) {
    await runner(s)(
      "git",
      [
        "-c",
        "credential.helper=",
        "-c",
        "credential.helper=!gh auth git-credential",
        "push",
        "--no-follow-tags",
        remote,
        j.proof!.sha + ":refs/heads/" + j.branch,
      ],
      tree,
      "github",
    );
  }
  private async lookup(j: Job, s: AbortSignal) {
    const pulls = await this.api(
      s,
      "/pulls?state=all&head=MaksimOrekhov:" + encodeURIComponent(j.branch),
      "map(.number)",
    );
    ensure(Array.isArray(pulls) && pulls.length <= 1 && (j.pr === undefined || j.pr === pulls[0]), "Состав Pull Request изменился.");
    if (!pulls.length) {
      const refs = await this.api(s, "/git/matching-refs/heads/" + j.branch, "map({ref,sha:.object.sha})");
      ensure(
        Array.isArray(refs) && (!refs.length ||
          (refs.length === 1 && refs[0].ref === "refs/heads/" + j.branch && sha(refs[0].sha))),
      );
      return { branchHead: refs[0]?.sha };
    }
    const pr = pulls[0];
    ensure(Number.isSafeInteger(pr) && pr > 0);
    const p = await this.api(
      s,
      "/pulls/" + pr,
      'select(has("merged_at")) | {number,state,merged,merged_at,merge_commit_sha,mergeable,mergeable_state,draft,commits,changed_files,head:.head.sha,branch:.head.ref,repo:.head.repo.full_name,base:.base.ref,target:.base.repo.full_name,baseSha:.base.sha}',
    );
    ensure(
      j.approval.repository === repository &&
        j.branch === "release/" + j.id && p?.number === pr &&
        p.repo === repository &&
        p.target === repository &&
        p.base === "main" &&
        p.branch === j.branch,
      "Цель или коммит PR изменён.",
    );
    // Only the identified PR can prove closure. Before a merge, GitHub may
    // populate merge_commit_sha with a test commit even for an unmerged PR.
    const closed = p.state === "closed";
    ensure(sha(p.head) && (closed || p.state === "open") &&
      ((p.merged === false && p.merged_at === null) ||
       (closed && p.merged === true && typeof p.merged_at === "string" &&
        Number.isFinite(Date.parse(p.merged_at)) && sha(p.merge_commit_sha))),
      "GitHub вернул неполные или противоречивые сведения о PR.");
    return { pr, p, closed };
  }

  async inspect(j: Job, s: AbortSignal): Promise<State> {
    const {pr,p,closed,branchHead} = await this.lookup(j,s);
    if (!pr) return {head:branchHead};
    ensure(j.proof && sha(j.proof.sha));
    j.pr = pr;
    // Never reinterpret a previously observed merge as a cancellation.
    ensure(!j.divergence?.merge || (p.merged && p.merge_commit_sha === j.divergence.merge),
      "GitHub ранее сообщил о слиянии. Сверьте историю PR и main вручную.");
    if (p.head !== j.proof.sha) {
      j.divergence = { head:p.head, merge:p.merged ? p.merge_commit_sha : undefined };
      if (p.merged)
        throw new Changed("PR слит с другим SHA. Сверьте коммиты PR и main вручную. Публикация не подтверждена.");
      // Closure authorizes cancellation only, never publication of a new HEAD.
      ensure(closed && j.recovery?.cancelling, closed
        ? "PR закрыт с другим SHA. Для отмены проверьте закрытие."
        : "PR открыт с другим SHA. Для отмены закройте его без слияния.");
    }
    if (p.merged) {
      if(j.desktop) ensure(p.baseSha===j.approval.base && p.commits===1,"Основание или состав слитого PR изменились.");
      return { pr, merged: p.merge_commit_sha };
    }
    if (closed) throw new Closed("PR закрыт без слияния. Проверьте выпуск перед новой отправкой.");
    ensure(
      p.state === "open" && !p.draft && p.commits === 1 && p.baseSha === j.approval.base,
      "PR закрыт, изменён или требует новой проверки.",
    );
    const files: { filename: string; status: string }[] = [];
    const addedCatalog="desktop" in j.proof && j.proof.addedCatalog;
    for (let page = 1; files.length < j.proof.files.length; page++) {
      const part = await this.api(
        s,
        "/pulls/" + pr + "/files?per_page=100&page=" + page,
        "map({filename,status})",
      );
      ensure(Array.isArray(part) && part.length > 0);
      files.push(...part);
    }
    ensure(
      p.changed_files === j.proof.files.length &&
        files.length === p.changed_files &&
        j.proof.files.every((f, i) =>
          files.some((x) => x.filename === f && x.status === (i || addedCatalog ? "added" : "modified")),
        ),
    );
    if (p.mergeable === false || p.mergeable_state === "dirty")
      throw new Changed("Ветка конфликтует с main. Повторите проверку.");
    return { pr, head: p.head, clean: p.mergeable === true && p.mergeable_state === "clean" };
  }
  async create(j: Job, s: AbortSignal) {
    const n = await this.api(s, "/pulls", ".number", {
      head: j.branch,
      base: "main",
      title: "Publish reviewed gallery edition",
      body: j.desktop ? "Reviewed Desktop Edition v1 and public PNG files. Manual merge only." : "Reviewed public catalog entry and WebP assets.",
    });
    ensure(Number.isSafeInteger(n) && n > 0);
    return n as number;
  }
  async ci(j: Job, s: AbortSignal) {
    if(j.desktop) {
      const testMerge=await this.api(s,"/pulls/"+j.pr,".merge_commit_sha");
      if(!sha(testMerge)) return "Ожидаем тестовое слияние";
      const parents=await this.api(s,"/commits/"+testMerge,"[.parents[].sha]");
      if(!same(parents,[j.approval.base,j.proof!.sha])) return "Ожидаем проверку слияния с актуальной main";
      return await desktopActions(this.api.bind(this),j,s) ? "Проверки пройдены" : "Ожидаем проверки Desktop";
    }
    const head = j.proof!.sha;
    for (const [workflow, name] of [
      ["quality", "verify"],
      ["backend", "backend"],
    ]) {
      const runs = await this.api(
        s,
        "/actions/workflows/" + workflow + ".yml/runs?event=pull_request&head_sha=" + head,
        ".workflow_runs | map({id,head_sha,head_branch,status,conclusion,prs:[.pull_requests[].number]})",
      );
      const r = runs[0];
      if (
        !r ||
        r.head_sha !== head ||
        r.head_branch !== j.branch ||
        !r.prs.includes(j.pr) ||
        r.status !== "completed"
      )
        return "Ожидаем " + name;
      if (r.conclusion !== "success")
        throw new Stop("Проверка " + name + " не прошла. Откройте PR и повторите CI.");
      ensure(Number.isSafeInteger(r.id));
      const jobs = await this.api(
        s,
        "/actions/runs/" + r.id + "/jobs",
        '.jobs | map({name,head_sha,conclusion,steps:[.steps[]|select(.conclusion=="success")|.name]})',
      );
      if (
        !jobs.some(
          (x: any) =>
            x.name === name &&
            x.head_sha === head &&
            x.conclusion === "success" &&
            (name !== "verify" || x.steps.includes("Check release-only changes against the merge base")),
        )
      )
        return "Нет обязательной проверки " + name;
    }
    return "Проверки пройдены";
  }
  // PUT /merge pins only the PR head. Neither a protection snapshot nor an
  // administrator's clean mergeability is an atomic condition on main.
  async merge(j: Job, _signal: AbortSignal): Promise<string | undefined> {
    ensure(j.mode === "auto" && j.approval.mode === "auto" && j.pr && j.proof);
    return undefined;
  }
  protected async get(path: string, s: AbortSignal) {
    const res = await fetch(new URL(path, site), {
      signal: AbortSignal.any([s, AbortSignal.timeout(12000)]),
      cache: "no-store",
      redirect: "error",
    });
    if (!res.ok) throw new Error();
    return res;
  }
  private async latestPages(s:AbortSignal) {
    const runs=await this.api(s,"/actions/workflows/quality.yml/runs?branch=main&event=push&status=success&per_page=1",
      ".workflow_runs | map({id,status,conclusion,head_sha})");
    const run=runs[0];
    ensure(run?.status==="completed" && run.conclusion==="success" && Number.isSafeInteger(run.id) && sha(run.head_sha),
      "Нет подтверждённого развёртывания Pages.");
    return {deployment:run.id as number,revision:run.head_sha as string};
  }
  // Independent evidence path. It cannot authorize push, create or merge.
  async published(j: Job, s: AbortSignal) {
    ensure(j.pr && j.exposed, "Нет подтверждённого номера PR.");
    const {p,pr} = await this.lookup(j,s);
    ensure(pr === j.pr && p.merged && (!j.merged || j.merged === p.merge_commit_sha) &&
      (!j.divergence?.merge || j.divergence.merge === p.merge_commit_sha),
      "Слияние этого PR не подтверждено. Проверьте номер, ветку и состояние PR.");
    const merge:string = p.merge_commit_sha, head:string = p.head;
    const main:string = await this.api(s,"/branches/main",".commit.sha");
    ensure(sha(main) && (merge===main || await this.api(s,"/compare/"+merge+"..."+main,".status")==="ahead"),
      "Слияние отсутствует в main.");
    const identity = {head,merge,main,revision:undefined as string|undefined,deployment:undefined as number|undefined};
    try {
      const proof = j.proof;
      ensure(proof && sha(proof.sha),"Нет исходного proof. Сверьте выпуск вручную.");
      if(j.desktop && "desktop" in proof) {
        ensure(p.baseSha===j.approval.base && (proof.sha===head || await this.api(s,"/compare/"+proof.sha+"..."+head,".status")==="ahead"));
        const result=await desktopLive(this.api.bind(this),this.get.bind(this),site,{...j,merged:merge},s,head,this.snapshot);
        ensure(main===result.main,"main изменилась. Повторите сверку.");
        return {...identity,...result,links:"links" in result?result.links:undefined};
      }
      ensure(!("desktop" in proof));
      validateEvidence(proof);
      ensure(proof.sha===head || await this.api(s,"/compare/"+proof.sha+"..."+head,".status")==="ahead",
        "Исходный коммит не входит в историю HEAD этого PR.");
      // A newer main can still be building. Pin the latest successful Pages
      // run and require the exact same release across all three revisions.
      const pages=await this.latestPages(s);
      Object.assign(identity,pages);
      ensure(pages.revision===main || await this.api(s,"/compare/"+pages.revision+"..."+main,".status")==="ahead",
        "Ревизия сайта не входит в main.");
      const blobs = new Map<string,string>();
      for (const rev of new Set([merge,main,pages.revision])) {
        const data = await this.api(s,"/contents/"+index+"?ref="+rev,".content");
        const catalog = JSON.parse(Buffer.from(data,"base64").toString());
        const id = Reflect.get(proof.entry.release,"id");
        const matches = catalog.filter((x:any)=>x.release.id===id);
        ensure(matches.length===1,"Каталог "+rev.slice(0,8)+" содержит записей выпуска — "+matches.length);
        if (!same(matches[0],proof.entry))
          throw new Changed("Каталог "+rev.slice(0,8)+" отличается от proof. Проверьте "+catalogDifference(proof.entry,matches[0])+".");
        const tree = await this.api(s,"/git/trees/"+rev+"?recursive=1",
          '{truncated,tree:[.tree[]|select(.path|startswith("app/public/releases/'+id+'/"))|{type,path,sha}]}');
        ensure(tree.truncated===false && tree.tree.length===proof.assets.length,"Отличается состав WebP в "+rev.slice(0,8));
        for (const a of proof.assets) {
          const file=tree.tree.find((x:any)=>x.path==="app/public/"+a.url.slice(2));
          ensure(file?.type==="blob" && sha(file.sha) && (!blobs.has(a.url)||blobs.get(a.url)===file.sha),
            "Отличается WebP "+a.url+" в "+rev.slice(0,8));
          blobs.set(a.url,file.sha);
        }
      }
      const result=await this.live({...j,merged:merge},s,{main,blobs,...pages});
      return {...identity,...result};
    } catch (e) {
      s.throwIfAborted();
      if (e instanceof Changed || e instanceof Stop) return {...identity,message:e.message,links:undefined};
      throw e;
    }
  }

  async live(j: Job, s: AbortSignal, audit?: {main:string;revision:string;deployment:number;blobs:Map<string,string>}): Promise<Live> {
    if(j.desktop){
      const state=await this.inspect(j,s);
      ensure(state.merged===j.merged && state.pr===j.pr);
      return desktopLive(this.api.bind(this),this.get.bind(this),site,j,s,undefined,this.snapshot);
    }
    const proof = j.proof!,
      rev = audit?.revision ?? await this.api(s, "/branches/main", ".commit.sha");
    ensure(!("desktop" in proof) && sha(rev) && sha(j.merged));
    if (rev !== j.merged && (await this.api(s, "/compare/" + j.merged + "..." + rev, ".status")) !== "ahead")
      throw new Stop("Слияние отсутствует в main.");
    const runs = await this.api(
      s,
      "/actions/workflows/quality.yml/runs?branch=main&head_sha=" + rev,
      ".workflow_runs | map({id,status,conclusion,head_sha})",
    );
    const run = runs[0];
    if (!run || run.head_sha !== rev || run.status !== "completed")
      return { message: "Ожидаем обновление Pages" };
    ensure(Number.isSafeInteger(run.id) && (!audit || run.id===audit.deployment));
    if (run.conclusion !== "success")
      throw new Stop("Сбой deployment. Проверьте Actions и повторите проверку.");
    const jobs = await this.api(
      s,
      "/actions/runs/" + run.id + "/jobs",
      ".jobs | map({name,head_sha,conclusion})",
    );
    if (
      !["verify", "deploy", "readback"].every((name) =>
        jobs.some((x: any) => x.name === name && x.head_sha === rev && x.conclusion === "success"),
      )
    )
      return { message: "Ожидаем deployment и проверку маршрутов" };
    const content = await this.api(s, "/contents/" + index + "?ref=" + rev, ".content");
    const catalog = JSON.parse(Buffer.from(content, "base64").toString());
    if (!catalog.some((e: unknown) => same(e, proof.entry)))
      throw new Stop("Утверждённый выпуск отсутствует в каталоге main.");
    const marker = await (await this.get("revision.json?rev=" + rev, s)).json();
    if (marker.revision !== rev) return { message: "Ожидаем обновление кеша Pages" };
    if (
      !marker.releases.some(
        (r: any) =>
          same(r.links, proof.routes) &&
          same(r.assets, proof.assets) &&
          r.release === Reflect.get(proof.entry.release, "id"),
      )
    )
      return { message: "Выпуск отсутствует в опубликованном каталоге" };
    for (const path of proof.routes) {
      const html = await (await this.get(path, s)).text();
      if (!html.includes('id="app"') || !html.includes('content="' + rev + '"'))
        return { message: "Ожидаем обновление страниц" };
    }
    for (const a of proof.assets) {
      const bytes = await this.get(a.url, s)
        .then(async (r) => Buffer.from(await r.arrayBuffer()))
        .catch(() => null);
      if (!bytes || bytes.length !== a.bytes || hash(bytes) !== a.sha256)
        return { message: "Часть изображений недоступна или изменилась" };
      if (audit) {
        const blob=createHash("sha1").update("blob "+bytes.length+"\0").update(bytes).digest("hex");
        ensure(blob===audit.blobs.get(a.url),"WebP на сайте отличается от Git. Проверьте "+a.url);
      }
    }
    if (audit && (!same(await this.latestPages(s),{deployment:audit.deployment,revision:rev}) ||
        (await (await this.get("revision.json?check="+rev,s)).json()).revision!==rev))
      return {message:"Сайт обновился. Повторите сверку."};
    if ((await this.api(s, "/branches/main", ".commit.sha")) !== (audit?.main ?? rev))
      return { message: "Проверяем более новую версию сайта" };
    return {
      message: rev === j.merged ? "Pages проверен" : "Проверена более новая версия сайта",
      links: proof.routes.map((x) => site + x),
    };
  }
}
