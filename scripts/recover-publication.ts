import {DatabaseSync} from "node:sqlite";
import {existsSync} from "node:fs";
import {jobs} from "../server/publication.ts";
import {recover} from "../server/recoverPublished.ts";
import {GitHub} from "../server/releaseRemote.ts";

const [file,action,id,token]=process.argv.slice(2);
if(!file || !existsSync(file) || !["preview","apply"].includes(action) || !id ||
   (action==="apply" && (!token || process.env.NS_WORKER_STOPPED!=="1")))
  throw Error("Остановите сервер. Укажите файл SQLite, preview или apply, ID операции и для применения токен просмотра и NS_WORKER_STOPPED=1.");
const db=new DatabaseSync(file,{readOnly:action==="preview"});
try{
  const result=await recover(db,new GitHub(),id,action,token);
  console.log(JSON.stringify({id,...result,stage:jobs(db).find(j=>j.id===id)?.stage}));
}finally{db.close()}
