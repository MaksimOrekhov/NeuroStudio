import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdtemp,readFile,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";

const read=name=>readFile(join(import.meta.dirname,name));
const json=async name=>JSON.parse(await read(name));
const hash=value=>createHash("sha256").update(value).digest("hex");
const proofDigest=p=>hash(JSON.stringify(["desktop.premiumQhd.v1",p.sourceKind,p.sourceSha256,
  p.sourceGraphSha256,p.retryOfSha256,p.profile,p.refineGraphSha256,p.resultSha256,p.cleanedSha256,p.pixelSha256]));
const request=await json("capabilities/request.json");
const required=await json("capabilities/required.json");
const proofSchema=await json("schema/proof.json");

for(const [name,sha] of Object.entries(await json("checksums/sha256.json")))
  assert.equal(hash(await read(name)),sha,name);
assert(process.argv[2],"Usage: node check.mjs /path/to/NeuroDreamsVerse/app");
const cwd=resolve(process.argv[2]);

function cli(version,folder,disabled=false,operation=folder?"validate":"capabilities"){
  assert(["validate","capabilities","review","prepare"].includes(operation));
  const child=spawnSync(process.execPath,["--experimental-strip-types","scripts/studio.mjs",...(folder?[folder]:[])],{
    cwd,encoding:"utf8",timeout:60000,env:{...process.env,NDV_DESKTOP_PREMIUM_DRY_RUN:version===2&&!disabled?"1":"0"},
    input:JSON.stringify({...request,desktopVersion:version,operation,...(operation==="review"?{preview:false}:{})})
  });
  if(child.error)throw child.error;
  assert(child.stdout,child.stderr);
  const result=JSON.parse(child.stdout);
  assert.equal(result.version,1);
  return result;
}
function supports(result){
  return result.ok===true&&Object.entries(required).every(([key,v])=>key==="operations"
    ?v.every(op=>result.data.operations.includes(op))&&!result.data.operations.includes("activate")
    :result.data[key]===v);
}
const caps=cli(2);
assert(supports(caps),JSON.stringify(caps));
assert(!supports({...caps,data:{...caps.data,capability:undefined}}));

async function run(base,c={}){
  const edition=await json("valid/"+base+".json");
  const folder=await mkdtemp(join(tmpdir(),"ns-contract-"));
  try{
    for(const w of edition.works){
      const {qhd,fullHd}=w.downloads;
      if(w.proof){
        assert.deepEqual(Object.keys(w.proof).sort(),[...proofSchema.required].sort());
        assert.equal(proofDigest(w.proof),w.proof.ownerApproval);
      }
      for(const f of [w.thumb,w.preview,fullHd,qhd]){
        assert(/^[01]-(qhd|fullHd|preview|thumb)\.png$/.test(f.path));
        const data=await read(c.image&&f===qhd?c.image:"valid/media/"+f.path);
        await writeFile(join(folder,f.path),data);
        if(c.image&&f===qhd){
          // Rebind byte-level checks so the CLI must detect the actual pixel/metadata error.
          f.sha256=w.proof.cleanedSha256=hash(data);
          f.bytes=data.length;
          for(const d of [w.thumb,w.preview,fullHd])d.sourceSha256=f.sha256;
          w.proof.ownerApproval=proofDigest(w.proof);
        }else assert.equal(hash(data),f.sha256);
      }
      if(c.method)qhd.method=c.method;
      if(c.patch)Object.assign(w.proof,c.patch);
      if(c.remove)delete w.proof[c.remove];
    }
    const save=()=>writeFile(join(folder,"edition.json"),JSON.stringify(edition));
    await save();
    if(c.revision){
      const before=cli(edition.version,folder,false,"review");
      edition.release.title="Revised Planes";
      await save();
      const after=cli(edition.version,folder);
      assert(before.ok&&after.ok);
      assert.notEqual(before.data.reviewId,after.data.reviewId);
      assert.notEqual(c.revision,c.approvedRevision);
      return;
    }
    const result=cli(edition.version,folder);
    if(c.error){
      assert.equal(result.ok,false,c.name);
      assert.equal(result.error.code,c.error,c.name);
      return;
    }
    assert(result.ok,JSON.stringify(result.error));
    assert(!JSON.stringify(result.data.entry).includes('"proof"'));
    assert.equal(result.data.entry.version,edition.version);
    if(base==="retry")for(const op of ["prepare","review"]){
      const other=cli(edition.version,folder,false,op);
      assert(other.ok);
      assert.equal(other.data.reviewId,result.data.reviewId);
    }
  }finally{await rm(folder,{recursive:true})}
}
for(const base of ["native","gentle","balanced","retry","mixed"]){
  await run(base);
  console.log("Accepted",base);
}
for(const c of await json("invalid/cases.json")){
  if(c.version||c.disabled){
    const result=cli(c.version??2,undefined,c.disabled);
    assert(!supports(result));
    assert.equal(result.error.code,c.error);
  }else await run(c.base??"balanced",c);
  console.log(c.revision?"New reviewId required":"Rejected",c.name);
}
