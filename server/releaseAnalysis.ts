import { createHash } from "node:crypto";
import sharp from "sharp";
import type { DatabaseSync } from "node:sqlite";
import type { DraftPick, ReleaseDraft } from "../src/releaseDraft.ts";
import type { Point, Value, WorkMeta } from "../src/releaseMetadata.ts";
import { chunkSize, previewEdge, effective, themeIssue, releaseFields, workFields, type Field, type Catalog, type Metadata } from "../src/releaseMetadata.ts";
import { CodexError } from "../src/codex.ts";
import { savedCapabilities } from "./publishing.ts";
import { DraftError } from "./draftSources.ts";
import { pixels,preview,warnings,wideFocus } from "./releasePixels.ts";
import { validateThemeField,validateValue,validateVision,validateField,instructions,type Vision } from "./releaseVision.ts";

export interface AnalysisCommand {
  target:number;
  field:string;
  operation:"set"|"accept"|"reject";
  value:unknown;
  consent:string;
  refresh:boolean;
}
export interface AnalysisContext {
  db:DatabaseSync;
  read:(p:DraftPick)=>Promise<Buffer>;
  publishingDir?:string;
  vision:Vision;
  signal:AbortSignal;
  current:()=>boolean;
}

export function invalidate(d:ReleaseDraft) {
  const m=d.metadata;
  if(!m) return;
  for(const id of Object.keys(m.works).map(Number)) {
    if(!d.picks.some(p=>p.frame===id && p.sha256===m.works[id].sha256)) delete m.works[id];
  }
  for(const field of Object.values(m.fields)) {
    delete field.vision;
    delete field.suggestion;
    delete field.advice;
    delete field.staleVision;
  }
  if(m.fields.theme) delete m.fields.theme.local;
  delete m.recommended;
  if(d.coverSource==="vision" || !d.picks.some(p=>p.frame===d.cover)) {
    d.cover=d.picks[0]?.frame??null;
    d.coverSource="local";
  }
  delete m.error;
  assess(m,d);
}

function assess(m:Metadata,d:ReleaseDraft) {
  const c=m.contract?.catalog;
  const missing=(fields:Record<string,Field>,keys:string[])=>keys.some(k=>!effective(fields[k])?.length);
  const incompatible=(fields:Record<string,Field>)=>Object.entries(fields).some(([k,f])=>{
    const v=effective(f);
    if(!v?.length) return false;
    try { validateValue(k,v,c); return false; } catch { return true; }
  });
  let partial=missing(m.fields,releaseFields);
  let review=!c || incompatible(m.fields) || !!(m.fields.theme?.manual===undefined && m.fields.theme?.advice?.review);
  const titles=new Set<string>();
  for(const p of d.picks) {
    const w=m.works[p.frame];
    if(!w) {partial=true;continue;}
    w.warnings=warnings(w,c);
    if (incompatible(w.fields)) w.warnings.push("Проверьте значения по каталогу сайта");
    const title=String(effective(w.fields.title) ?? "").toLowerCase();
    if(title && titles.has(title)) w.warnings.push("Название повторяется");
    titles.add(title);
    if(w.warnings.length) review=true;
    if(missing(w.fields,workFields)) partial=true;
  }
  m.state=partial?"partial":review?"review":"complete";
}

async function currentContract(publishingDir:string|undefined, fallback:Metadata["contract"]) {
  const saved=await savedCapabilities(publishingDir);
  if(!saved) return fallback;
  const {themes,lighting,hair,ratios,colors,tags,themeDescriptions,collectionThemes}=saved.data as unknown as Catalog;
  const catalog:Catalog={themes,lighting,hair,ratios,colors,...(tags?{tags}:{}),
    ...(themeDescriptions?{themeDescriptions}:{}),...(collectionThemes?{collectionThemes}:{})};
  return {version:1 as const,sha:saved.sha,catalog};
}

export async function verifyContract(m:Metadata,publishingDir?:string) {
  // A stale dictionary cannot certify a multi-theme release after capability discovery fails.
  const latest=await currentContract(publishingDir,m.contract?.catalog.collectionThemes ? null : m.contract);
  if(JSON.stringify(latest)!==JSON.stringify(m.contract))
    throw new DraftError("Каталог сайта изменился. Повторите подготовку выпуска.",409);
}

// Theme vocabulary changes do not invalidate unrelated pixel analysis or editorial fields.
function workContract(c?: Catalog) {
  if (!c) return;
  const { colors, lighting, hair, ratios, tags } = c;
  return JSON.stringify({ colors, lighting, hair, ratios, tags });
}

function reconcileTheme(previous: Field, catalog: Catalog): Field {
  const aliases = catalog.collectionThemes?.legacy;
  const canonical = (value: Value) =>
    typeof value === "string" && aliases && Object.hasOwn(aliases, value) ? aliases[value] : value;

  // Preserve even incompatible author decisions so the editor can explain and block them.
  const next: Field = {};
  if (previous.manual !== undefined) next.manual = canonical(previous.manual);

  // Only the latest proposal owns the advice. A rejected one remains opt-in.
  const slot = previous.vision !== undefined ? "vision" : "suggestion";
  const proposal = previous[slot];
  if (proposal !== undefined) {
    const value = canonical(proposal);
    if (themeIssue(value, catalog)) next.staleVision = true;
    else {
      next[slot] = value;
      if (previous.advice) next.advice = previous.advice;
    }
  } else if (previous.staleVision || previous.local !== undefined) {
    // R1 could leave only a local copy. Its lost provenance cannot be reconstructed.
    next.staleVision = true;
  }
  return next;
}

function applyTheme(fields: Metadata["fields"], proposal: ReturnType<typeof validateThemeField>) {
  // Replace, rather than overlay, the previous proposal and any legacy fallback.
  const manual = fields.theme?.manual;
  fields.theme = manual === undefined ? proposal : { manual, ...proposal };
}

export async function localAnalysis(d:ReleaseDraft,ctx:AnalysisContext) {
  const start=Date.now();
  const old=d.metadata;
  const contract=await currentContract(ctx.publishingDir,old?.contract ?? null);
  const works:Metadata["works"]={};
  // A new commit often changes only published content. Preserve compatible metadata and cover.
  const sameWorkContract=workContract(old?.contract?.catalog)===workContract(contract?.catalog);
  for(const p of d.picks) {
    const prior=old?.works[p.frame];
    if(prior?.sha256===p.sha256 && sameWorkContract) works[p.frame]=prior;
    else {
      const w=await pixels(await ctx.read(p),p.sha256,contract?.catalog);
      if(prior?.sha256===p.sha256) for(const [key,f] of Object.entries(prior.fields)) {
        if(f.manual!==undefined) (w.fields[key]??={}).manual=f.manual;
      }
      works[p.frame]=w;
    }
  }
  const m:Metadata={schema:1,contract,works,fields:old?.fields ?? {},recommended:old?.recommended,state:"local",
    stats:old?.stats ?? {at:new Date().toISOString(),ms:Date.now()-start,requests:0,tokens:null,cached:false}};
  d.metadata=m;
  const theme = m.fields.theme && contract && reconcileTheme(m.fields.theme, contract.catalog);
  if(old && !sameWorkContract) invalidate(d);
  if(theme) m.fields.theme=theme;
  assess(m,d);
  if(!old) m.state="local";
}

function checkTarget(m:Metadata,cmd:AnalysisCommand) {
  const {target,field}=cmd;
  if(!Number.isSafeInteger(target) || target<0 || (target && !m.works[target]) ||
    typeof field!=="string" || (field && !(target?workFields:releaseFields).includes(field)))
    throw new DraftError("Выберите доступное поле выпуска.");
}
export function editMetadata(d:ReleaseDraft,cmd:AnalysisCommand) {
  const m=d.metadata;
  if(!m || !cmd.field) throw new DraftError("Сначала подготовьте выпуск.");
  checkTarget(m,cmd);
  const fields=cmd.target ? m.works[cmd.target].fields : m.fields;
  const f=fields[cmd.field]??={};
  if(cmd.field==="theme") delete f.local;
  if(cmd.operation==="reject") {
    if(f.vision!==undefined) f.suggestion=f.vision;
    delete f.vision;
  }
  else if(cmd.operation==="accept" && f.vision!==undefined) {
    f.suggestion=f.vision;
    f.manual=validateValue(cmd.field,f.vision,m.contract?.catalog);
    delete f.vision;
  } else if(cmd.operation==="set") {
    if(cmd.value===null) {
      if(cmd.field==="theme" && f.vision===undefined && f.suggestion!==undefined)
        f.vision=validateValue("theme",f.suggestion,m.contract?.catalog);
      delete f.manual;
    }
    else {
      f.manual=validateValue(cmd.field,cmd.value,m.contract?.catalog);
      if(cmd.field==="theme") delete f.staleVision;
    }
  } else throw new DraftError("Предложение недоступно.");
  assess(m,d);
}

export function acceptSuggestions(d:ReleaseDraft,target:number) {
  const m=d.metadata;
  if(!m || !Number.isSafeInteger(target) || (target && !m.works[target])) throw new DraftError("Выберите работу.");
  const groups=target?[m.works[target].fields]:[m.fields,...Object.values(m.works).map(w=>w.fields)];
  for(const fields of groups) for(const [key,f] of Object.entries(fields)) {
    if(f.manual!==undefined || f.vision===undefined) continue;
    f.manual=validateValue(key,f.vision,m.contract?.catalog);
    f.suggestion=f.vision;
    delete f.vision;
  }
  assess(m,d);
}

function message(error:unknown) {
  if(error instanceof DraftError) return error.message;
  if(error instanceof CodexError) {
    if(error.code==="CODEX_AUTH_FAILED") return "Нет авторизации. Войдите в Codex и повторите анализ.";
    if(error.code==="CODEX_TIMEOUT") return "Время анализа истекло. Повторите позже или выберите один кадр.";
    if(error.code==="CODEX_INVALID_JSON") return "Vision вернул некорректный JSON. Проверьте поля вручную.";
  }
  return "Vision недоступен. Проверьте запуск Codex и соединение или заполните поля вручную.";
}

async function overview(picks:DraftPick[],ctx:AnalysisContext) {
  const cols=Math.ceil(Math.sqrt(picks.length));
  const side=Math.floor(previewEdge/cols);
  const images:{input:Buffer;top:number;left:number}[]=[];
  for(const [i,p] of picks.entries()) {
    ctx.signal.throwIfAborted();
    const input=await sharp(await ctx.read(p)).resize(side,side,{fit:"contain"}).jpeg().toBuffer();
    images.push({input,top:Math.floor(i/cols)*side,left:(i%cols)*side});
  }
  return sharp({create:{width:cols*side,height:Math.ceil(picks.length/cols)*side,channels:3,background:"black"}})
    .composite(images).jpeg().toBuffer();
}

function applyLandscape(work:WorkMeta, raw:Point) {
  work.rawLandscape=raw;
  (work.fields.landscape??={}).vision=wideFocus(work,raw);
}

export async function analyzeVision(d:ReleaseDraft,cmd:AnalysisCommand,ctx:AnalysisContext) {
  const m=d.metadata, c=m?.contract?.catalog;
  if(!m || !c) throw new DraftError("Проверьте подключение к сайту или заполните поля вручную.");
  checkTarget(m,cmd);
  if(cmd.consent!==(d.privacy==="public"?"selected":"sensitive") || typeof cmd.refresh!=="boolean")
    throw new DraftError("Подтвердите передачу выбранных копий в OpenAI.",403);
  if(cmd.field==="palette") throw new DraftError("Палитра определяется локально.");
  const picks=d.picks.filter(p=>!cmd.target || p.frame===cmd.target);
  if(!picks.length || picks.some(p=>m.works[p.frame]?.sha256!==p.sha256))
    throw new DraftError("Обновите локальный анализ.");
  const {db,signal}=ctx;
  const start=Date.now();
  let requests=0,total:number|null=0,completed=0;
  const seen=new Set<string>();
  if(cmd.target) for(const [id,w] of Object.entries(m.works)) {
    if(Number(id)!==cmd.target) seen.add(String(effective(w.fields.title)??"").toLowerCase());
  }
  delete m.error;
  db.exec("CREATE TABLE IF NOT EXISTS vision_results (key TEXT PRIMARY KEY, result TEXT NOT NULL)");
  const fresh=()=>{
    signal.throwIfAborted();
    if(!ctx.current()) throw new DraftError("Черновик изменён. Обновите его перед анализом.",409);
  };
  const large=picks.length>chunkSize;
  const checkContract=async()=>{
    await verifyContract(m,ctx.publishingDir);
    fresh();
  };
  const step=large?chunkSize-1:chunkSize;
  for(let offset=0;offset<picks.length;offset+=step) {
    fresh();
    const part=picks.slice(offset,offset+step);
    const scope={field:cmd.field,single:!!cmd.target,overview:large && offset===0?picks.length:undefined};
    const key=createHash("sha256").update(JSON.stringify([m.schema,m.contract,previewEdge,chunkSize,process.env.CODEX_MODEL,
      instructions(part.length,c,scope),picks.map(p=>cmd.target?p.sha256:[p.frame,p.variant,p.sha256]),offset])).digest("hex");
    try {
      const cache=!cmd.refresh && db.prepare("SELECT result FROM vision_results WHERE key=?").get(key);
      let json:unknown;
      if(cache) {
        try { json=JSON.parse(String(cache.result)); }
        catch { throw new DraftError("Кэш анализа повреждён. Выберите «Повторить заново»."); }
      } else {
        const images:Buffer[]=[];
        if(scope.overview) images.push(await overview(picks,ctx));
        for(const p of part) images.push(await preview(await ctx.read(p)));
        await checkContract();
        requests++;
        const result=await ctx.vision(images,c,signal,scope);
        await checkContract();
        json=result.json;
        total=total===null || result.tokens===null ? null : total+result.tokens;
      }
      const store=()=>{
        if(!cache) db.prepare("INSERT OR REPLACE INTO vision_results VALUES(?,?)").run(key,JSON.stringify(json));
      };
      if(cmd.field) {
        const fields=cmd.target?m.works[cmd.target].fields:m.fields;
        if(cmd.field==="theme") applyTheme(fields,validateThemeField(json,c));
        else {
          const value=validateField(json,cmd.field,c);
          if(cmd.target && cmd.field==="title" && seen.has(String(value).toLowerCase()))
            throw new DraftError("Vision повторил название. Проверьте работы.");
          if(cmd.field==="landscape") applyLandscape(m.works[cmd.target],value as Point);
          else (fields[cmd.field]??={}).vision=value;
        }
        store();
        completed=picks.length;
        break;
      }
      const answer=validateVision(json,part.length,c,scope.overview);
      for(const work of answer.works) {
        const name=work.title.toLowerCase();
        if(seen.has(name)) throw new DraftError("Vision повторил название. Проверьте работы.");
        seen.add(name);
      }
      store();
      if(!cmd.target && offset===0) {
        applyTheme(m.fields,answer.theme);
        for(const field of ["title","description"] as const)
          (m.fields[field]??={}).vision=answer[field];
        m.recommended=picks[answer.cover-1].frame;
        if(d.coverSource==="local" || d.coverSource==="vision") {
          d.cover=m.recommended; d.coverSource="vision";
        }
      }
      for(const item of answer.works) {
        const work=m.works[part[item.id-1].frame];
        for(const field of ["title","alt","tags","hair","light","portrait"] as const)
          (work.fields[field]??={}).vision=item[field];
        const {subject,center,uncertain,faces,cropRisk}=item;
        Object.assign(work,{subject,center,uncertain,faces,cropRisk,regions:item.regions});
        applyLandscape(work,item.landscape);
      }
      completed+=part.length;
    } catch(e) {
      fresh();
      if(e instanceof DraftError && e.status===409) throw e;
      m.error=message(e);
      break;
    }
  }
  fresh();
  m.stats={at:new Date().toISOString(),ms:Date.now()-start,requests,tokens:requests?total:null,cached:!requests && !m.error};
  assess(m,d);
  if(completed<picks.length) m.state="partial";
}
