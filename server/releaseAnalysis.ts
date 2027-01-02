import { localSuggestions } from "./releaseSuggestions.ts";
import { createHash } from "node:crypto";
import sharp from "sharp";
import type { DatabaseSync } from "node:sqlite";
import type { DraftPick, ReleaseDraft } from "../src/releaseDraft.ts";
import type { Point, Value, WorkMeta } from "../src/releaseMetadata.ts";
import { chunkSize, previewEdge, effective, pinned, themeIssue, releaseFields, workFields, applicableFields, type Field, type Catalog, type Metadata } from "../src/releaseMetadata.ts";
import { CodexError } from "../src/codex.ts";
import { savedCapabilities } from "./publishing.ts";
import { DraftError } from "./draftSources.ts";
import { pixels,preview,warnings,wideFocus } from "./releasePixels.ts";
import { validateThemeField,validateValue,validateVision,validateField,instructions,type Vision } from "./releaseVision.ts";

export interface AnalysisCommand {
  target:number;
  field:string;
  operation:"set"|"accept"|"reject"|"unlock"|"restore"|"keep"|"local";
  value:unknown;
  consent:string;
  refresh:boolean;
  onlyEmpty?:boolean;
}
export interface AnalysisContext {
  db:DatabaseSync;
  read:(p:DraftPick)=>Promise<Buffer>;
  publishingDir?:string;
  vision:Vision;
  signal:AbortSignal;
  current:()=>boolean;
}

function authorEdits(fields:Record<string,Field>,stale=false) {
  const saved:Record<string,Field>={};
  for (const [key,f] of Object.entries(fields)) if(f.manual!==undefined)
    saved[key]={manual:f.manual,accepted:f.accepted,source:f.source,unlocked:f.unlocked,stale:stale||f.stale};
  return saved;
}

export function invalidate(d:ReleaseDraft,previous?:DraftPick[]) {
  const m=d.metadata;
  if(!m) return;
  if(previous && previous.length===d.picks.length &&
     previous.every(p=>JSON.stringify(p)===JSON.stringify(d.picks.find(q=>q.frame===p.frame)))) {
    // All values are bound to scene IDs. Only the ordered series cache needs refreshing.
    delete m.localKey;
    delete m.recommended;
    assess(m,d);
    return;
  }
  for(const id of Object.keys(m.works).map(Number)) {
    const current=d.picks.find(p=>p.frame===id);
    if(!current || current.sha256!==m.works[id].sha256 ||
      (previous && JSON.stringify(current)!==JSON.stringify(previous.find(p=>p.frame===id)))) {
      const edits=authorEdits(m.works[id].fields,true);
      if(Object.keys(edits).length) (m.savedEdits??={})[id]=edits;
      delete m.works[id];
    }
  }
  for(const field of Object.values(m.fields)) {
    delete field.previous;
    delete field.compare;
    delete field.local;
    delete field.vision;
    delete field.suggestion;
    delete field.advice;
    delete field.staleVision;
  }
  if(m.fields.theme) delete m.fields.theme.local;
  delete m.localKey;
  delete m.localCover;
  delete m.recommended;
  if((d.coverSource==="vision" && !d.coverPinned) || !d.picks.some(p=>p.frame===d.cover)) {
    d.cover=d.picks[0]?.frame??null;
    d.coverSource="local";
    delete d.coverPinned;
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
    w.warnings=warnings(w,c,d.contentMode);
    if(Object.values(w.fields).some(f=>f.stale)) w.warnings.push("Исходник изменился. Проверьте сохранённые правки");
    if (incompatible(w.fields)) w.warnings.push("Проверьте значения по каталогу сайта");
    const title=String(effective(w.fields.title) ?? "").toLowerCase();
    if(title && titles.has(title)) w.warnings.push("Название повторяется");
    titles.add(title);
    if(w.warnings.length) review=true;
    if(missing(w.fields,applicableFields(d.contentMode))) partial=true;
  }
  m.state=partial?"partial":review?"review":"complete";
}

async function currentContract(publishingDir:string|undefined, fallback:Metadata["contract"]) {
  const saved=await savedCapabilities(publishingDir);
  if(!saved) return fallback;
  const {themes,lighting,hair,ratios,colors,tags,themeDescriptions,collectionThemes,mobileScenery}=saved.data as unknown as Catalog;
  const catalog:Catalog={themes,lighting,hair,ratios,colors,...(mobileScenery?{mobileScenery}:{}),...(tags?{tags}:{}),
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
  const next: Field = previous.rejected?{rejected:true}:{};
  if (previous.manual !== undefined) Object.assign(next,{manual:canonical(previous.manual),accepted:previous.accepted,source:previous.source,unlocked:previous.unlocked});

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

function propose(fields:Record<string,Field>,key:string,proposal:Field,compare=false) {
  const prior=fields[key]??{};
  const next:Field=key==="theme"?{...authorEdits({theme:prior}).theme,...proposal}:{...prior,...proposal};
  delete next.rejected;
  delete next.previous;
  delete next.compare;
  if(prior.unlocked && !compare) {
    delete next.manual;
    delete next.accepted;
    delete next.source;
    delete next.unlocked;
    delete next.stale;
  }
  // Store at most one rollback snapshot, even after several retries.
  const baseline=prior.compare && prior.previous ? prior.previous : prior;
  if(effective(baseline)!==undefined &&
     (compare || prior.unlocked || (!pinned(prior) && prior.vision!==undefined && JSON.stringify(prior.vision)!==JSON.stringify(proposal.vision)))) {
    const snapshot={...baseline};
    delete snapshot.previous;
    delete snapshot.compare;
    next.previous=snapshot;
    if(compare) next.compare=true;
  }
  fields[key]=next;
}

export async function localAnalysis(d:ReleaseDraft,ctx:AnalysisContext) {
  const start=Date.now();
  const old=d.metadata;
  const contract=await currentContract(ctx.publishingDir,old?.contract ?? null);
  const localKey=createHash("sha256").update(JSON.stringify([
    "mobile-v2",d.contentMode??"character",contract,
    d.picks.map(p=>[p.frame,p.variant,p.sha256,p.premium?.profile,p.premium?.sourceSha256])
  ])).digest("hex");
  if(old?.localKey===localKey && old.fields.theme?.local===undefined &&
      d.picks.every(p=>old.works[p.frame]?.sha256===p.sha256)) return;
  const works:Metadata["works"]={};
  // A new commit often changes only published content. Preserve compatible metadata and cover.
  const sameWorkContract=workContract(old?.contract?.catalog)===workContract(contract?.catalog);
  for(const p of d.picks) {
    ctx.signal.throwIfAborted();
    const prior=old?.works[p.frame];
    if(prior?.sha256===p.sha256 && sameWorkContract) works[p.frame]=prior;
    else {
      const w=await pixels(await ctx.read(p),p.sha256,contract?.catalog);
      const edits=prior?authorEdits(prior.fields,prior.sha256!==p.sha256):old?.savedEdits?.[p.frame];
      for(const [key,f] of Object.entries(edits??{})) Object.assign(w.fields[key]??={},f);
      if(old?.savedEdits) delete old.savedEdits[p.frame];
      works[p.frame]=w;
    }
  }
  const m:Metadata={schema:1,contract,works,savedEdits:old?.savedEdits,fields:old?.fields ?? {},recommended:old?.recommended,state:"local",
    stats:old?.stats ?? {at:new Date().toISOString(),ms:Date.now()-start,requests:0,tokens:null,cached:false}};
  d.metadata=m;
  const theme = m.fields.theme && contract && (JSON.stringify(old?.contract)!==JSON.stringify(contract) || m.fields.theme.local!==undefined)
    ? reconcileTheme(m.fields.theme, contract.catalog) : undefined;
  if(old && !sameWorkContract) invalidate(d);
  if(theme) m.fields.theme=theme;
  m.localKey=localKey;
  const suggestions=localSuggestions(d.picks.map(p=>works[p.frame]),d.contentMode??"character",contract?.catalog);
  const suggest=(fields:Record<string,Field>,key:string,value?:Value)=>{
    if(!value?.length) return;
    const field=fields[key]??={};
    if(field.local===undefined && !field.rejectedLocal) field.local=value;
  };
  suggest(m.fields,"title",suggestions.title);
  suggest(m.fields,"description",suggestions.description);
  suggestions.works.forEach((item,index)=>{
    const fields=works[d.picks[index].frame].fields;
    suggest(fields,"title",item.title);
    suggest(fields,"alt",item.alt);
  });
  const cover=d.picks[suggestions.cover];
  if(cover) {
    m.localCover={frame:cover.frame,reason:suggestions.coverReason};
    if(!d.coverPinned && d.coverSource==="local" && (!old || (sameWorkContract && !old.localCover))) d.cover=cover.frame;
  }
  assess(m,d);
  if(!old || (old.state==="local" && sameWorkContract)) m.state="local";
  if(old?.error) m.error=old.error;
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
  if(d.contentMode==="scenery" && cmd.field==="hair") throw new DraftError("Выберите доступное поле локации.");
  if(cmd.field==="theme") delete f.local;
  if(cmd.operation==="unlock" && pinned(f)) {
    f.unlocked=true;
  } else if(cmd.operation==="keep" && f.stale && f.manual!==undefined) {
    delete f.stale;
  } else if(cmd.operation==="local" && f.local!==undefined && ["portrait","landscape"].includes(cmd.field)) {
    f.manual=validateValue(cmd.field,f.local,m.contract?.catalog);
    f.accepted=true;
    f.source="local";
    delete f.unlocked;
    delete f.stale;
    delete f.previous;
    delete f.compare;
  } else if(cmd.operation==="restore" && f.suggestion!==undefined) {
    f.manual=validateValue(cmd.field,f.suggestion,m.contract?.catalog);
    f.accepted=true;
    f.source="vision";
    delete f.previous;
    delete f.compare;
    delete f.rejected;
    delete f.unlocked;
    delete f.stale;
  } else if(cmd.operation==="reject" && f.previous) {
    fields[cmd.field]=f.previous;
  } else if(cmd.operation==="reject") {
    if(f.vision!==undefined) { f.suggestion=f.vision; f.rejected=true; }
    else if(f.local!==undefined && ["title","description","alt","tags"].includes(cmd.field)) {
      f.rejectedLocal=true;
      delete f.local;
    } else throw new DraftError("Предложение недоступно.");
    delete f.vision;
  }
  else if(cmd.operation==="accept" && (f.vision??f.local)!==undefined) {
    if(f.vision!==undefined) f.suggestion=f.vision;
    f.manual=validateValue(cmd.field,f.vision??f.local,m.contract?.catalog);
    f.accepted=true;
    f.source=f.vision!==undefined?"vision":"local";
    delete f.unlocked;
    delete f.compare;
    delete f.previous;
    delete f.stale;
    delete f.rejected;
    delete f.vision;
  } else if(cmd.operation==="set") {
    delete f.accepted;
    delete f.source;
    delete f.unlocked;
    delete f.compare;
    delete f.previous;
    delete f.stale;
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

export function acceptSuggestions(d:ReleaseDraft,target:number,unlock=false) {
  const m=d.metadata;
  if(!m || !Number.isSafeInteger(target) || (target && !m.works[target])) throw new DraftError("Выберите работу.");
  const works=target?[m.works[target]]:Object.values(m.works);
  if(!target) d.coverPinned=!unlock;
  for(const w of works) if(w.regions) w.regionsPinned=!unlock;
  const groups=works.map(w=>w.fields);
  if(!target) groups.unshift(m.fields);
  for(const fields of groups) for(const [key,f] of Object.entries(fields)) {
    if(unlock) {
      if(pinned(f)) f.unlocked=true;
      continue;
    }
    if(f.unlocked) { delete f.unlocked; continue; }
    if(f.manual!==undefined || f.compare || !(f.vision??f.local)?.length || (key==="theme" && !f.vision)) continue;
    f.manual=validateValue(key,f.vision??f.local,m.contract?.catalog);
    f.accepted=true;
    f.source=f.vision!==undefined?"vision":"local";
    delete f.previous;
    if(f.vision!==undefined) { f.suggestion=f.vision; delete f.rejected; }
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

function applyLandscape(work:WorkMeta, raw:Point, compare=false) {
  work.rawLandscape=raw;
  propose(work.fields,"landscape",{vision:wideFocus(work,raw)},compare);
}

export async function analyzeVision(d:ReleaseDraft,cmd:AnalysisCommand,ctx:AnalysisContext) {
  const m=d.metadata, c=m?.contract?.catalog;
  if(!m || !c) throw new DraftError("Проверьте подключение к сайту или заполните поля вручную.");
  checkTarget(m,cmd);
  if(d.privacy==="private") throw new DraftError("Для частного заказа доступен только локальный анализ.",403);
  if(d.contentMode==="scenery" && cmd.field==="hair") throw new DraftError("Выберите доступное поле локации.");
  if(cmd.consent!==(d.privacy==="public"?"selected":"sensitive") || typeof cmd.refresh!=="boolean")
    throw new DraftError("Подтвердите передачу выбранных копий в OpenAI.",403);
  if(cmd.field==="palette") throw new DraftError("Палитра определяется локально.");
  const picks=d.picks.filter(p=>!cmd.target || p.frame===cmd.target);
  if(!picks.length || picks.some(p=>m.works[p.frame]?.sha256!==p.sha256))
    throw new DraftError("Обновите локальный анализ.");
  if(!cmd.field) {
    const needs=(fields:Record<string,Field>,keys:string[])=>keys.some(key=>{
      const f=fields[key];
      return !pinned(f) && !(cmd.onlyEmpty && effective(f)?.length) && (!f?.rejected || cmd.refresh);
    });
    const editable=(!cmd.target && needs(m.fields,releaseFields)) ||
      picks.some(p=>needs(m.works[p.frame].fields,applicableFields(d.contentMode).filter(k=>k!=="palette")));
    if(!editable && cmd.onlyEmpty) return;
    if(!editable) throw new DraftError("Все поля закреплены. Снимите закрепление или обновите отдельное поле.");
  }
  const {db,signal}=ctx;
  const start=Date.now();
  let requests=0,total:number|null=0,completed=0;
  const seen=new Set<string>();
  if(cmd.target) for(const [id,w] of Object.entries(m.works)) {
    if(Number(id)!==cmd.target) seen.add(String(effective(w.fields.title)??"").toLowerCase());
  }
  const eligible=(f?:Field)=>!(cmd.onlyEmpty && effective(f)?.length) && (!f?.rejected || cmd.refresh) && !(f?.accepted && pinned(f));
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
    const scope={contentMode:d.contentMode??"character",field:cmd.field,single:!!cmd.target,overview:large && offset===0?picks.length:undefined};
    const key=createHash("sha256").update(JSON.stringify([m.schema,m.contract,previewEdge,chunkSize,process.env.CODEX_MODEL,
      instructions(part.length,c,scope),"mobile-v2",scope.contentMode,picks.map(p=>[p.frame,p.variant,p.sha256,p.premium?.profile,p.premium?.sourceSha256]),offset])).digest("hex");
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
        if(cmd.field==="theme") propose(fields,"theme",validateThemeField(json,c),true);
        else {
          const value=validateField(json,cmd.field,c);
          if(cmd.target && cmd.field==="title" && seen.has(String(value).toLowerCase()))
            throw new DraftError("Vision повторил название. Проверьте работы.");
          if(cmd.field==="landscape") applyLandscape(m.works[cmd.target],value as Point,true);
          else propose(fields,cmd.field,{vision:value},true);
        }
        store();
        completed=picks.length;
        break;
      }
      const answer=validateVision(json,part.length,c,scope.overview,scope.contentMode);
      for(const work of answer.works) {
        const name=work.title.toLowerCase();
        if(seen.has(name)) throw new DraftError("Vision повторил название. Проверьте работы.");
        seen.add(name);
      }
      store();
      if(!cmd.target && offset===0) {
        if(eligible(m.fields.theme)) propose(m.fields,"theme",answer.theme);
        for(const field of ["title","description"] as const)
          if(eligible(m.fields[field])) propose(m.fields,field,{vision:answer[field]});
        if(!cmd.onlyEmpty || !m.recommended) m.recommended=picks[answer.cover-1].frame;
        if(!cmd.onlyEmpty && d.coverPinned!==true && (d.coverPinned===false || d.coverSource==="local" || d.coverSource==="vision")) {
          d.cover=m.recommended!; d.coverSource="vision";
        }
      }
      for(const item of answer.works) {
        const work=m.works[part[item.id-1].frame];
        for(const field of ["title","alt","tags","hair","light","portrait"] as const)
          if(item[field] && eligible(work.fields[field])) propose(work.fields,field,{vision:item[field]});
        const {subject,center,uncertain,faces,cropRisk}=item;
        if(!cmd.onlyEmpty || !work.subject) Object.assign(work,{subject,center,uncertain,faces,cropRisk});
        if(!work.regionsPinned && item.regions && (!cmd.onlyEmpty || !work.regions)) {
          work.regions=item.regions;
          work.regionsSource="vision";
        }
        if(eligible(work.fields.landscape)) applyLandscape(work,item.landscape);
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
