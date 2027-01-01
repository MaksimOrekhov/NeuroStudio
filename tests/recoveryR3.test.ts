import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import sharp from "sharp";
import {panelPrompt,recover,recoveryPlan,retryReason} from "../server/recovery.ts";

test("panel correction retains the subject, setting and sky colour",()=>{
 const text="Olive coat and ankle boots. Soft pearl sky occupies the upper quarter above her hair. Silver water.";
 assert.match(panelPrompt(text),/Olive coat and ankle boots\. Soft pearl sky blends gradually into the surrounding scenery\. Silver water\./);
});

const auto={mode:"auto",attempts:2,budget:1} as const;
const row={file:"scene-01.png",flags:[{code:"panel"},{code:"edge"}]};
test("recovery requires explicit permission, bounded budget and corroboration",()=>{
 assert.throws(()=>recoveryPlan(auto,false));
 assert.throws(()=>recoveryPlan({...auto,mode:"review",afterPass:true},true));
 assert.equal(recoveryPlan({...auto,afterPass:true},true).afterPass,true);
 for(const n of [0,3,-1,1.5,NaN])assert.throws(()=>recoveryPlan({...auto,attempts:n},true));
 assert.throws(()=>recoveryPlan({...auto,budget:9},true));
 assert.equal(retryReason(row,"review"),undefined);
 assert.equal(retryReason(row,"failed"),undefined);
 for(const code of ["faces","panel","unknown","clock","crop"])assert.equal(retryReason({...row,flags:[{code}]},"auto"),undefined);
 assert.equal(retryReason(row,"auto"),"panel");
});
test("immutable retries, uncertain submit and shared budget",async t=>{
 const dir=await mkdtemp(join(tmpdir(),"ns-recovery-"));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const node=(inputs:Record<string,unknown>)=>({class_type:"test",inputs});
 const graph={"90:76":node({seed:7}),"46":node({filename_prefix:"original"}),"90:77":node({text:"studio"}),"90:74":node({width:512,height:512})};
 const sources=new Map([[row.file,{graph,sha:"a",promptId:"source"}]]);
 let count=0,sent:unknown;
 const client={submit:async(g:unknown)=>{count++;sent=g;return "new"},
 waitForImages:async()=>({images:[{filename:"x",type:"output",subfolder:""}],history:{prompt:[0,"new",sent]}}),
 download:async()=>sharp({create:{width:512,height:512,channels:3,background:"white"}}).png().toBuffer()};
 const budget={remaining:1};
 const passed=await recover(client,dir,sources,auto,budget,[row,row],"desktop",()=>{},
   async(file)=>({file,flags:[{code:"lateral"}]}));
 assert.equal(passed.size,0);
 assert.equal(count,1);assert.equal(budget.remaining,0);
 const op=JSON.parse(await readFile(join(dir,row.file+".retry-1.json"),"utf8"));
 assert.equal(op.state,"done");assert.notEqual(op.seed,7);
 assert.equal(graph["46"].inputs.filename_prefix,"original");
 await assert.rejects(recover(client,dir,sources,auto,{remaining:1},[row],"desktop",()=>{}),/PNG повтора/);
 await rm(join(dir,row.file+".retry-1.json"));
 await assert.rejects(recover(client,dir,sources,auto,{remaining:1},[row],"desktop",()=>{}),/PNG повтора/);
 assert.equal(count,1);
 const other={...row,file:"scene-02.png"};sources.set(other.file,sources.get(row.file)!);
 client.submit=async()=>{throw Error("transport")};
 await assert.rejects(recover(client,dir,sources,auto,{remaining:1},[other],"desktop",()=>{}),/transport/);
 await assert.rejects(recover(client,dir,sources,auto,{remaining:1},[other],"desktop",()=>{}),/EEXIST/);
});
