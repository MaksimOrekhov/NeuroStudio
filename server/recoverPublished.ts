import type {DatabaseSync} from "node:sqlite";
import {jobs,save,hash} from "./publication.ts";
import type {GitHub} from "./releaseRemote.ts";
import {DraftError} from "./draftSources.ts";

export async function recover(db:DatabaseSync,remote:GitHub,id:string,action:string,token="",signal=AbortSignal.timeout(180000)){
  const row=()=>jobs(db).find(j=>j.id===id);
  const j=row();
  if (!j || j.replaced || !j.pr || !j.exposed || j.needsConsent ||
      ["live","archived","cancelled"].includes(j.stage) || (j.stage==="review" && !j.reconcile))
    throw new DraftError("Операция недоступна для сверки.",409);
  const before=JSON.stringify(j);
  const result=await remote.published(j,signal);
  signal.throwIfAborted();
  const live=!!result.links?.length;
  const preview={...result,live,token:hash(before+JSON.stringify(result))};
  if(action==="preview")return preview;
  if(token!==preview.token || action!==(live?"apply":"archive"))
    throw new DraftError("Сверка изменилась. Сначала повторите просмотр.",409);
  db.exec("BEGIN IMMEDIATE");
  try{
    if(JSON.stringify(row())!==before)throw new DraftError("Запись изменилась. Повторите сверку.",409);
    j.decision={at:new Date().toISOString(),previous:j.stage,priorMessage:j.message,recovery:j.recovery,
      head:result.head,merge:result.merge,main:result.main,revision:result.revision,deployment:result.deployment,reason:result.message,token};
    j.merged=result.merge;
    j.stage=live?"live":"archived";
    j.links=result.links;
    j.deployment=result.message;
    j.message=live?"Подтверждено независимой сверкой.":"Слияние подтверждено. Повторная отправка заблокирована.";
    delete j.reconcile;
    delete j.resume;
    delete j.recovery;
    db.exec("CREATE TABLE IF NOT EXISTS publication_pause(singleton INTEGER PRIMARY KEY CHECK(singleton=1));INSERT OR IGNORE INTO publication_pause VALUES(1)");
    save(db,j);
    db.exec("COMMIT");
  } catch(e){db.exec("ROLLBACK");throw e}
  return preview;
}
