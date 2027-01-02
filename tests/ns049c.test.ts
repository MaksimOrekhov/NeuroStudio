import {GitHub} from "../server/releaseRemote.ts";
import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import { mkdir,mkdtemp,rm,writeFile } from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import sharp from "sharp";
import Fastify from "fastify";
import {invalidate} from "../server/releaseAnalysis.ts";
import {draftRoutes} from "../server/drafts.ts";
import {DraftError} from "../server/draftSources.ts";
import {Reviews,fingerprint,projection,verifyReview} from "../server/releaseReview.ts";
import {issues} from "../src/releaseReview.ts";
import type {Review} from "../src/releaseReview.ts";
import {savedCapabilities} from "../server/publishing.ts";
import {instructions,validateField,validateVision,type Vision} from "../server/releaseVision.ts";
import {pixels,preview,warnings,wideFocus} from "../server/releasePixels.ts";
import {CodexError} from "../src/codex.ts";
import {crop,effective,origin,pinned,previewEdge,chunkSize} from "../src/releaseMetadata.ts";
import type {ReleaseDraft} from "../src/releaseDraft.ts";
import {confirmedSelection,manualValue} from "../web/src/releasePreparation.ts";

const catalog={themes:["Wild"],hair:["Pink"],lighting:["Moonlit"],colors:{Ocean:"#4889fa",Ruby:"#dd1030"},ratios:[20,16]};
const data={...catalog,operations:["capabilities","status","prepare","review","validate","activate"],
  roles:["thumb","preview","download"],limits:{edge:900,master:100,output:90,download:50},
  focus:"xy",slug:"slug",asset:"url",text:"English",format:"NS-007",maxSceneBytes:1000,withdraw:false};
const point={x:.4,y:.2};
const work=(id:number)=>({id,title:"Night "+id,alt:"A woman stands by a river.",tags:["river","moon"],hair:"Pink",
  light:"Moonlit",portrait:point,landscape:point,center:point,subject:point,faces:1,uncertain:false,cropRisk:false});
const answer=(count:number)=>({title:"Wild River",description:"A silver river winds through the valley.",
  theme:"Wild",cover:count,works:Array.from({length:count},(_,i)=>work(i+1))});
const token=(d:ReleaseDraft)=>({draftId:d.draftId,revision:d.revision});
const vision={field:"",target:0,consent:"selected",refresh:false};
const manual={field:"title",operation:"set",target:0,value:"Moon Rise"};
const png=(background:string)=>sharp({create:{width:840,height:1100,channels:3,background}})
  .withMetadata({exif:{IFD0:{Artist:"SECRET TEST OWNER"}}}).png().toBuffer();

async function fixture(t:TestContext,privacy="public",count=2,offline=false,reviews?:Reviews,remote?:GitHub) {
  const root=await mkdtemp(join(tmpdir(),"NS 049C "));
  const dir=join(root,"collections"),folder=join(dir,"original"),batches=join(root,"batches");
  await mkdir(folder,{recursive:true});
  if(!offline) await writeFile(join(root,"settings.json"),JSON.stringify({last:{sha:"a".repeat(40),data}}));
  const frames=[];
  const image=await png("#102f60");
  for(let i=1;i<=count;i++) {
    const file="scene-"+String(i).padStart(2,"0")+".png";
    frames.push({frame:i,status:"done",png:file,seed:123456});
    await writeFile(join(folder,file),i===1?image:await png("rgb("+i*10+",0,0)"));
  }
  await writeFile(join(folder,"collection.json"),JSON.stringify({title:"SECRET TITLE",frames,
    status:"done",frameCount:count,releasePrivacy:privacy}));
  await writeFile(join(folder,"feedback.json"),JSON.stringify({note:"SECRET FEEDBACK"}));
  const calls:Parameters<Vision>[]=[];
  const provider:{run:Vision}={run:async images=>({json:answer(images.length),tokens:123})};
  function start() {
    const app=Fastify();
    draftRoutes(app,dir,batches,root,async(...args)=>{calls.push(args);return provider.run(...args);},reviews,remote ?? new class extends GitHub {
      override async inspect():Promise<never>{throw Error("offline fixture");}
    });
    return app;
  }
  let app=start();
  t.after(async()=>{await app.close();await rm(root,{recursive:true,force:true});});
  const call=(action:string,fields:object)=>app.inject({method:"POST",url:"/api/drafts",
    headers:{host:"localhost",origin:"http://localhost"},payload:{action,...fields}});
  const edit=async(d:ReleaseDraft,action:string,fields:object={})=>{
    const r=await call(action,{...token(d),...fields});
    assert.equal(r.statusCode,200,r.body);
    return r.json().draft as ReleaseDraft;
  };
  let draft:ReleaseDraft=(await call("create",{collectionId:"original"})).json().draft;
  if(privacy!=="public") draft=await edit(draft,"select",{frame:1,variant:1});
  return {draft,edit,call,calls,provider,folder,root,restart:async()=>{await app.close();app=start();}};
}

test("client consent cannot survive dismissal or bypass sensitive confirmation",()=>{
  const selection={target:12,field:"portrait",refresh:true};
  assert.equal(confirmedSelection(undefined,"public",true),null);
  assert.equal(confirmedSelection(selection,"private",true),null);
  for(const mode of ["unknown"] as const) {
    assert.equal(confirmedSelection(selection,mode,false),null);
    assert.deepEqual(confirmedSelection(selection,mode,true),{...selection,consent:"sensitive"});
  }
  assert.deepEqual(confirmedSelection(selection,"public",false),{...selection,consent:"selected"});
  assert.deepEqual(manualValue("portrait","0.23, 0.18"),[.23,.18]);
  assert.deepEqual(manualValue("tags","moon, stars"),["moon","stars"]);
  assert.equal(manualValue("description","  " ),null);
  assert.equal(manualValue("alt","Moon, over water"),"Moon, over water");
});

test("pixel analysis, blue shadows, JPEG cleanup and focal geometry",async()=>{
  const bytes=await png("#102f60");
  assert.ok((await sharp(bytes).metadata()).exif);
  const out=await preview(bytes), meta=await sharp(out).metadata();
  assert.equal(meta.format,"jpeg");
  assert.equal(meta.height,previewEdge);
  assert.ok(!meta.exif && !meta.xmp && !meta.icc && !out.includes("SECRET"));
  const w=await pixels(bytes,"hash",catalog);
  assert.equal(w.width,840);
  assert.equal(w.height,1100);
  assert.deepEqual(w.fields.palette.local,["Ocean"]);
  assert.notDeepEqual(w.center,[.5,.5]);
  assert.deepEqual(crop(1000,2000,.5,[.25,.25],true),{x:0,y:0,width:1000,height:2000});
  assert.equal(crop(1000,2000,2,[.5,.25],false).y,375);
  w.subject=[.5,.13];
  assert.ok(wideFocus(w,[.5,.3])[1]<.1);
  w.faces=2;
  assert.match(warnings(w,catalog).join(),/Несколько лиц/);
  w.faces=0;
  assert.match(warnings(w,catalog).join(),/Лицо не видно/);
});

test("strict response shape, English text, coordinates, dynamic lists and future tag catalog",()=>{
  const good=answer(2);
  assert.equal(validateVision(good,2,catalog).cover,2);
  for(const patch of [{id:2},{id:0},{id:"1"},{title:"Night 2"},{hair:"Other"},{light:"Unknown"},
    {tags:[]},{tags:["x","X"]},{tags:["https://secret"]},{title:"Кадр"},{alt:"a".repeat(301)},
    {alt:"Prompt 5"},{portrait:{x:.5,y:1.1}},{landscape:[0,1]},{subject:{x:NaN,y:0}},
    {regions:[{kind:"eye",left:.4,top:0,right:.1,bottom:.3}]},{regions:[{kind:"hair",left:.4,top:0,right:.6,bottom:.3}]},{faces:-1},{cropRisk:"false"},{palette:["Ruby"]}])
    assert.throws(()=>validateVision({...good,works:[{...work(1),...patch},work(2)]},2,catalog));
  for(const json of [null,{},[],{...good,theme:"fake"},{...good,cover:3},{...good,works:[work(1)]}])
    assert.throws(()=>validateVision(json,2,catalog));
  assert.throws(()=>validateVision(good,2,{...catalog,tags:["river"]}));
  assert.throws(()=>validateField({title:"Sun",alt:"Moon"},"title",catalog));
  assert.deepEqual(instructions(1,catalog,{single:true,field:"alt"}).schema.required,["alt"]);
});

test("old draft, offline local and manual values never contact provider",async t=>{
  const f=await fixture(t,"public",2,true);
  assert.equal(f.draft.metadata,undefined);
  const local=await f.edit(f.draft,"local");
  assert.equal(local.metadata!.contract,null);
  assert.equal(local.metadata!.works[1].dominant.length,1);
  const saved=await f.edit(local,"metadata",manual);
  assert.equal((await f.call("vision",{...token(saved),...vision})).statusCode,400);
  await f.restart();
  const reread=(await f.call("open",{draftId:saved.draftId})).json().draft;
  assert.equal(effective(reread.metadata.fields.title),"Moon Rise");
  assert.equal(f.calls.length,0);
  await writeFile(join(f.root,"settings.json"),JSON.stringify({last:{code:"github"},compatible:{sha:"a".repeat(40),data}}));
  assert.deepEqual((await savedCapabilities(f.root))!.data.themes,["Wild"]);
});

for(const privacy of ["public","unknown","private"]) test("explicit consent and selected clean bytes only: "+privacy,async t=>{
  const f=await fixture(t,privacy);
  let d=f.draft;
  if(d.picks.length===2)d=await f.edit(d,"remove",{frame:2});
  d=await f.edit(d,"local");
  for(const consent of ["",false,privacy==="public"?"sensitive":"selected"])
    assert.equal((await f.call("vision",{...token(d),...vision,consent})).statusCode,403);
  assert.equal(f.calls.length,0);
  if(privacy==="private") {
    assert.equal((await f.call("vision",{...token(d),...vision,consent:"sensitive"})).statusCode,403);
    assert.equal(f.calls.length,0);
    return;
  }
  const done=await f.edit(d,"vision",{...vision,consent:privacy==="public"?"selected":"sensitive"});
  assert.equal(f.calls.length,1);
  const [images,c,,scope]=f.calls[0];
  assert.equal(images.length,1);
  assert.deepEqual(images[0],await preview(await png("#102f60")));
  assert.doesNotMatch(JSON.stringify(instructions(1,c,scope)),/SECRET|123456|original|\.png/);
  assert.deepEqual(done.metadata!.works[1].fields.palette.local,["Ocean"]);
  assert.equal(done.metadata!.stats.tokens,123);
});

test("manual title and cover survive, cache across restart, single work and field, accept/reject, removal",async t=>{
  const f=await fixture(t);
  let d=await f.edit(f.draft,"cover",{frame:1});
  d=await f.edit(d,"local");
  d=await f.edit(d,"metadata",manual);
  d=await f.edit(d,"vision",vision);
  assert.equal(d.cover,1);
  assert.equal(d.metadata!.recommended,2);
  assert.equal(effective(d.metadata!.fields.title),"Moon Rise");
  assert.equal(origin(d.metadata!.fields.title),"manual");
  await f.restart();
  d=await f.edit(d,"vision",vision);
  assert.equal(d.metadata!.stats.cached,true);
  assert.equal(f.calls.length,1);
  d=await f.edit(d,"metadata",{...manual,operation:"accept",value:null});
  assert.equal(effective(d.metadata!.fields.title),"Wild River");
  const second=d.metadata!.works[2];
  f.provider.run=async()=>({json:{alt:"A small red bird."},tokens:null});
  d=await f.edit(d,"vision",{...vision,target:1,field:"alt",refresh:true});
  assert.equal(f.calls[1][0].length,1);
  assert.equal(d.metadata!.works[1].fields.alt.vision,"A small red bird.");
  assert.deepEqual(d.metadata!.works[2],second);
  d=await f.edit(d,"metadata",{...manual,target:1,field:"alt",operation:"reject",value:null});
  assert.equal(d.metadata!.works[1].fields.alt.vision,work(1).alt);
  d=await f.edit(d,"move",{frame:2,direction:-1});
  assert.equal(d.metadata!.recommended,undefined);
  f.provider.run=async()=>({json:answer(2),tokens:null});
  d=await f.edit(d,"vision",vision);
  assert.equal(f.calls.length,3);
  assert.equal(d.metadata!.recommended,1);
  d=await f.edit(d,"remove",{frame:1});
  assert.equal(d.metadata!.works[1],undefined);
  assert.deepEqual(d.metadata!.works[2].sha256,second.sha256);
});

test("NS-110 Mobile Scenery prepares only landscape fields and reports site incompatibility",async t=>{
  const f=await fixture(t,"public",1);
  await writeFile(join(f.folder,"collection.json"),JSON.stringify({
    generation:{contentMode:"scenery"},title:"SECRET TITLE",status:"done",frameCount:1,
    frames:[{frame:1,status:"done",png:"scene-01.png"}],releasePrivacy:"public"
  }));
  let d:ReleaseDraft=(await f.call("create",{collectionId:"original"})).json().draft;
  assert.equal(d.contentMode,"scenery");
  d=await f.edit(d,"local");
  assert.equal(f.calls.length,0);
  assert.equal(d.metadata!.localCover?.frame,1);
  const {hair,...item}=work(1);
  f.provider.run=async()=>({json:{...answer(1),works:[{...item,faces:0,alt:"A silver river winds through a valley."}]},tokens:3});
  d=await f.edit(d,"vision",vision);
  assert.equal(f.calls[0][3].contentMode,"scenery");
  assert.equal(d.metadata!.error,undefined);
  assert.equal(d.metadata!.works[1].fields.hair,undefined);
  assert.equal(issues(d).some(i=>i.field==="hair"),false);
  assert.match(issues(d)[0].message,/Сайт требует/);
  assert.throws(()=>projection(d),DraftError);
  d.metadata!.contract!.catalog.mobileScenery = {capability:"mobile.scenery.v1"};
  const [scene] = projection(d).works;
  assert.equal(scene.content,"scenery");
  assert.ok(!Object.hasOwn(scene,"hair") && !Object.hasOwn(scene,"characterId"));
});

test("NS-110 accepted copy survives a changed source, rejection survives cache and fill",async t=>{
  const f=await fixture(t,"public",1);
  let d=await f.edit(f.draft,"local");
  d=await f.edit(d,"vision",vision);
  d=await f.edit(d,"metadata",{...manual,operation:"accept",target:1,field:"alt",value:null});
  d=await f.edit(d,"metadata",{...manual,operation:"reject",target:1,field:"title",value:null});
  d=await f.edit(d,"local");
  d=await f.edit(d,"fill",vision);
  assert.equal(d.metadata!.works[1].fields.title.vision,undefined);
  assert.equal(f.calls.length,1);
  await writeFile(join(f.folder,"scene-01.png"),await png("#bb5533"));
  d=await f.edit(d,"select",{frame:1,variant:1});
  d=await f.edit(d,"local");
  const alt=d.metadata!.works[1].fields.alt;
  assert.equal(alt.accepted,true);
  assert.equal(alt.stale,true);
  assert.ok(issues(d).some(i=>i.target===1 && i.field==="alt"));
  assert.equal(alt.manual,work(1).alt);
  assert.equal(alt.vision,undefined);
  d=await f.edit(d,"vision",vision);
  assert.equal(f.calls.length,2);
  assert.equal(effective(d.metadata!.works[1].fields.alt),work(1).alt);
});

test("NS-110 local only reopens without a new revision and respects rejection",async t=>{
  const f=await fixture(t);
  let d=await f.edit(f.draft,"local");
  assert.ok(d.metadata!.fields.title.local);
  assert.equal((await f.edit(d,"local")).revision,d.revision);
  d=await f.edit(d,"metadata",{...manual,operation:"reject",value:null});
  d=await f.edit(d,"local");
  assert.equal(effective(d.metadata!.fields.title),undefined);
  assert.equal(f.calls.length,0);
  const localAlt=effective(d.metadata!.works[1].fields.alt);
  d=await f.edit(d,"fill",vision);
  assert.equal(effective(d.metadata!.works[1].fields.alt),localAlt);
  assert.equal(effective(d.metadata!.works[1].fields.hair),"Pink");
});

test("NS-110 rechecks private status before sending an existing public draft",async t=>{
  const f=await fixture(t,"public",1);
  const d=await f.edit(f.draft,"local");
  await writeFile(join(f.folder,"collection.json"),JSON.stringify({
    status:"done",frameCount:1,frames:[{frame:1,status:"done",png:"scene-01.png"}],releasePrivacy:"private"
  }));
  assert.equal((await f.call("vision",{...token(d),...vision})).statusCode,403);
  assert.equal(f.calls.length,0);
});

test("NS-110 R1 Mobile pinning preserves origin and prevents pointless Vision requests",async t=>{
  const f=await fixture(t);
  const a=answer(2);
  f.provider.run=async()=>({json:{...a,works:a.works.map(w=>({...w,regions:[]}))},tokens:4});
  let d=await f.edit(await f.edit(f.draft,"local"),"vision",vision);
  d=await f.edit(d,"accept",{target:0});
  assert.equal(d.coverSource,"vision");
  assert.equal(d.coverPinned,true);
  const fields=d.metadata!.works[1].fields;
  for(const key of ["alt","title","hair","portrait","landscape","palette"]){
    assert.equal(pinned(fields[key]),true);
    assert.equal(origin(fields[key]),key==="palette"?"local":"vision");
  }
  assert.equal(d.metadata!.works[1].regionsPinned,true);
  assert.equal(d.metadata!.works[1].regionsSource,"vision");
  for(const key of ["title","description","theme"]) assert.equal(origin(d.metadata!.fields[key]),"vision");
  for(const target of [0,1]) {
    const blocked=await f.call("vision",{...token(d),...vision,target,refresh:true});
    assert.equal(blocked.statusCode,400);
    assert.match(blocked.body,/закреплены/);
  }
  d=await f.edit(d,"fill",vision);
  assert.equal(f.calls.length,1);
  await f.restart();
  d=(await f.call("open",{draftId:d.draftId})).json().draft;
  d=await f.edit(d,"unlock",{target:1});
  assert.equal(pinned(d.metadata!.works[1].fields.alt),false);
  assert.equal(origin(d.metadata!.works[1].fields.alt),"vision");
  assert.equal(pinned(d.metadata!.works[2].fields.alt),true);
  assert.equal(d.metadata!.works[1].regionsPinned,false);
  d=await f.edit(d,"unlock",{target:0});
  assert.equal(d.coverPinned,false);
  assert.equal(pinned(d.metadata!.fields.theme),false);
  assert.equal(effective(d.metadata!.fields.title),a.title);
  assert.equal(origin({accepted:true,manual:"Legacy"}),"unknown");
});

test("NS-110 R1 compare, reject, accept and edit one Vision suggestion in isolation",async t=>{
  const f=await fixture(t);
  let d=await f.edit(await f.edit(f.draft,"local"),"vision",vision);
  const second=d.metadata!.works[2],focus=d.metadata!.works[1].fields.portrait,cover=d.cover;
  for(const [target,field,value] of [[0,"title","Low Tide"],[0,"description","Dawn breaks over the river."],
    [1,"title","Harbour at Dawn"],[1,"alt","A river curves beneath the trees."]] as const){
    const read=()=>target?d.metadata!.works[target].fields[field]:d.metadata!.fields[field];
    const original=structuredClone(read());
    f.provider.run=async()=>({json:{[field]:value},tokens:10});
    const proposal={...vision,target,field,refresh:true};
    const operation={target,field,value:null};
    d=await f.edit(d,"vision",proposal);
    assert.equal(effective(read()),effective(original));
    assert.equal(read().vision,value);
    d=await f.edit(d,"metadata",{...operation,operation:"reject"});
    assert.deepEqual(read(),original);
    d=await f.edit(d,"vision",proposal);
    d=await f.edit(d,"metadata",{...operation,operation:"accept"});
    assert.equal(effective(read()),value);
    assert.equal(origin(read()),"vision");
    assert.equal(pinned(read()),true);
    d=await f.edit(d,"metadata",{...operation,operation:"set",value:"Edited "+value});
    assert.equal(origin(read()),"manual");
    assert.equal(pinned(read()),true);
    d=await f.edit(d,"metadata",{...operation,operation:"unlock"});
    assert.equal(effective(read()),"Edited "+value);
    assert.equal(pinned(read()),false);
    assert.deepEqual(d.metadata!.works[2],second);
    assert.deepEqual(d.metadata!.works[1].fields.portrait,focus);
    assert.equal(d.cover,cover);
  }
});

test("NS-110 R1 reorder retains copy and accepted focus, removal marks restored edits stale",async t=>{
  const f=await fixture(t);
  let d=await f.edit(await f.edit(f.draft,"local"),"vision",vision);
  const first=d.metadata!.fields,meta={target:1,field:"portrait",value:null};
  d=await f.edit(d,"metadata",{...meta,operation:"local"});
  assert.equal(origin(d.metadata!.works[1].fields.portrait),"local");
  d=await f.edit(d,"metadata",{...meta,operation:"accept"});
  assert.equal(origin(d.metadata!.works[1].fields.portrait),"vision");
  d=await f.edit(d,"reorder",{frame:1,index:1});
  assert.deepEqual(d.metadata!.fields,first);
  d=await f.edit(d,"remove",{frame:1});
  d=await f.edit(d,"select",{frame:1,variant:1});
  d=await f.edit(d,"local");
  const focus=d.metadata!.works[1].fields.portrait;
  assert.equal(focus.stale,true);
  assert.equal(origin(focus),"vision");
  assert.equal(pinned(focus),true);
});

test("NS-110 R1 Mobile source identity includes Premium profile even with identical bytes",async t=>{
  const f=await fixture(t,"public",1);
  const original=await f.edit(await f.edit(f.draft,"local"),"vision",vision);
  const accepted=await f.edit(original,"accept",{target:1});
  const proof={file:"scene-01.png",sourceSha256:"a".repeat(64),sourceWidth:768,sourceHeight:1152,
    width:1536,height:2304,seed:1,model:"crimson-oath-v03" as const};
  for(const [from,to] of [[undefined,"gentle"],["gentle","balanced"],["balanced",undefined]] as const) {
    const d=structuredClone(accepted);
    if(from) d.picks[0].premium={...proof,profile:from};
    const before=structuredClone(d.picks);
    if(to) d.picks[0].premium={...proof,profile:to};
    else delete d.picks[0].premium;
    invalidate(d,before);
    assert.equal(d.metadata!.works[1],undefined);
    assert.equal(d.metadata!.localKey,undefined);
    const alt=d.metadata!.savedEdits![1].alt;
    assert.equal(alt.stale,true);
    assert.equal(origin(alt),"vision");
    assert.equal(effective(alt),work(1).alt);
  }
});

test("late result after concurrent change or source replacement cannot commit",async t=>{
  const f=await fixture(t);
  let d=await f.edit(f.draft,"local");
  f.provider.run=async()=>{
    d=await f.edit(d,"metadata",manual);
    return {json:answer(2),tokens:1};
  };
  assert.equal((await f.call("vision",{...token(d),...vision})).statusCode,409);
  f.provider.run=async()=>{
    await writeFile(join(f.folder,"scene-01.png"),await png("green"));
    return {json:answer(2),tokens:1};
  };
  assert.equal((await f.call("vision",{...token(d),...vision})).statusCode,409);
  const opened=(await f.call("open",{draftId:d.draftId})).json().draft;
  assert.equal(opened.status,"blocked");
  assert.equal(opened.metadata.fields.title.manual,manual.value);
  const rebound=await f.edit(opened,"select",{frame:1,variant:1});
  assert.equal(rebound.metadata!.works[1],undefined);
  assert.ok(rebound.metadata!.works[2]);
});

test("timeout, missing auth, launch, invalid JSON: one attempt and no raw errors",async t=>{
  const f=await fixture(t);
  let d=await f.edit(f.draft,"local");
  d=await f.edit(d,"metadata",manual);
  for(const code of ["CODEX_TIMEOUT","CODEX_AUTH_FAILED","CODEX_LAUNCH_FAILED","CODEX_INVALID_JSON"] as const) {
    f.provider.run=async()=>{throw new CodexError("SECRET",code);};
    d=await f.edit(d,"vision",vision);
    assert.ok(d.metadata!.error);
    assert.ok(!d.metadata!.error!.includes("SECRET"));
    assert.equal(d.metadata!.stats.requests,1);
    assert.equal(d.metadata!.fields.title.manual,manual.value);
  }
  assert.equal(f.calls.length,4);
});

test("large set uses overview, bounded groups and retains a validated partial result",async t=>{
  const f=await fixture(t,"public",chunkSize+1);
  const d=await f.edit(f.draft,"local");
  f.provider.run=async(images,c,signal,scope)=>{
    if(!scope.overview) throw new CodexError("timeout","CODEX_TIMEOUT");
    return {json:{...answer(images.length-1),cover:scope.overview},tokens:5};
  };
  const partial=await f.edit(d,"vision",vision);
  assert.equal(partial.metadata!.state,"partial");
  assert.equal(partial.metadata!.recommended,chunkSize+1);
  assert.equal(f.calls.length,2);
  assert.ok(f.calls.every(([images])=>images.length<=chunkSize));
  assert.ok(partial.metadata!.works[1].fields.alt.vision);
});

test("landscape uses raw proposal once across series, scene, field, cache and manual edits",async t=>{
  const f=await fixture(t);
  let d=await f.edit(f.draft,"local");
  const field={...vision,target:1,field:"landscape"};
  f.provider.run=async()=>({json:{landscape:point},tokens:1});
  d=await f.edit(d,"vision",field);
  const w=()=>d.metadata!.works[1];
  assert.deepEqual(w().fields.landscape.vision,[.4,.2]); // no subject yet
  f.provider.run=async images=>({json:answer(images.length),tokens:1});
  d=await f.edit(d,"vision",vision);
  const expected=wideFocus(w(),[.4,.2]);
  assert.notDeepEqual(expected,[.4,.2]);
  const portrait=structuredClone(w().fields.portrait);
  const check=()=>{
    assert.deepEqual(w().fields.landscape.vision,expected);
    assert.deepEqual(w().rawLandscape,[.4,.2]);
    assert.deepEqual(w().fields.portrait,portrait);
    assert.deepEqual(w().warnings,warnings(w(),catalog));
  };
  check();
  d=await f.edit(d,"vision",{...vision,target:1});
  check();
  d=await f.edit(d,"vision",field);
  assert.ok(d.metadata!.stats.cached);
  check();
  d=await f.edit(d,"metadata",{target:1,field:"landscape",operation:"set",value:[.9,.9]});
  f.provider.run=async()=>({json:{landscape:point},tokens:1});
  for(const refresh of [true,false,false]){
    d=await f.edit(d,"vision",{...field,refresh});
    check();
    assert.deepEqual(effective(w().fields.landscape),[.9,.9]);
  }
});

const changeCatalog=(root:string)=>writeFile(join(root,"settings.json"),
  JSON.stringify({last:{sha:"b".repeat(40),data:{...data,hair:["Blue"]}}}));

for(const source of ["vision","manual","local"]) test("contract change resets only automatic cover: "+source,async t=>{
  const f=await fixture(t);
  let d=await f.edit(f.draft,"local");
  if(source!=="local") d=await f.edit(d,"vision",vision);
  if(source==="manual") d=await f.edit(d,"cover",{frame:2});
  d=await f.edit(d,"metadata",manual);
  d=await f.edit(d,"metadata",{target:1,field:"hair",operation:"set",value:"Pink"});
  d=await f.edit(d,"local");
  assert.equal(d.coverSource,source);
  const calls=f.calls.length;
  await changeCatalog(f.root);
  await f.restart();
  d=await f.edit(d,"local");
  assert.equal(d.cover,source==="manual"?2:1);
  assert.equal(d.coverSource,source==="manual"?"manual":"local");
  assert.equal(d.metadata!.recommended,undefined);
  assert.equal(d.metadata!.fields.title.manual,manual.value);
  assert.equal(d.metadata!.works[1].fields.hair.manual,"Pink");
  assert.match(d.metadata!.works[1].warnings.join(),/каталогу/);
  assert.equal(f.calls.length,calls);
  await f.restart();
  f.provider.run=async()=>({json:{...answer(2),works:[1,2].map(i=>({...work(i),hair:"Blue"}))},tokens:1});
  d=await f.edit(d,"vision",vision);
  assert.equal(f.calls.length,calls+1);
  assert.equal(d.metadata!.recommended,2);
  assert.equal(d.coverSource,source==="manual"?"manual":"vision");
  d=await f.edit(d,"move",{frame:2,direction:-1});
  assert.equal(d.metadata!.recommended,undefined);
  assert.equal(d.cover,2);
  d=await f.edit(d,"remove",{frame:2});
  assert.equal(d.cover,1);
  d=await f.edit(d,"remove",{frame:1});
  assert.equal(d.cover,null);
  assert.equal(d.coverSource,"local");
});

test("contract change during request rejects stale Vision before saving",async t=>{
  const f=await fixture(t);
  const d=await f.edit(f.draft,"local");
  f.provider.run=async()=>{await changeCatalog(f.root);return {json:answer(2),tokens:1};};
  assert.equal((await f.call("vision",{...token(d),...vision})).statusCode,409);
  assert.equal((await f.call("vision",{...token(d),...vision})).statusCode,409);
  assert.equal(f.calls.length,1);
});

test("corrupt cache preserves prior results until explicit refresh, concurrent request is blocked",async t=>{
  const f=await fixture(t);
  let d=await f.edit(f.draft,"local");
  f.provider.run=async()=>{
    assert.equal((await f.call("vision",{...token(d),...vision})).statusCode,409);
    return {json:answer(2),tokens:1};
  };
  d=await f.edit(d,"vision",vision);
  const {DatabaseSync}=await import("node:sqlite");
  const db=new DatabaseSync(join(f.root,"release-drafts.sqlite"));
  try {db.exec("UPDATE vision_results SET result='{'");} finally {db.close();}
  d=await f.edit(d,"vision",vision);
  assert.ok(d.metadata!.error);
  assert.equal(d.metadata!.recommended,2);
  assert.equal(f.calls.length,1);
  d=await f.edit(d,"vision",{...vision,refresh:true});
  assert.equal(d.metadata!.error,undefined);
  assert.equal(f.calls.length,2);
  await changeCatalog(f.root);
  assert.equal((await f.call("vision",{...token(d),...vision})).statusCode,409);
  assert.equal((await f.call("metadata",{...token(d),operation:"accept",target:1,field:"title",value:null})).statusCode,409);
});

class LocalReviews extends Reviews {
  available=true;
  expire(id:string){this.sessions.get(id)!.review.preview.expiresAt=new Date(0).toISOString();}
  active(){return this.sessions.size;}
  override async reachable(){return this.available;}
  base="a".repeat(40);
  override async current(_:ReleaseDraft,base:string){return base===this.base;}
  override async prepare(d:ReleaseDraft){
    projection(d);
    const review={reviewId:"f".repeat(64),base:this.base,preview:{expiresAt:new Date(Date.now()+60000).toISOString()}} as Review;
    review.entry={release:{title:"Test"}} as Review["entry"];
    this.sessions.set(d.draftId,{review,identity:"{}",content:fingerprint(d),revision:d.revision,stop(){}});
    return {review,identity:"{}"};
  }
}
const confirmations={rights:true,publicOnly:true,reviewId:"f".repeat(64)};
test("NS-049D manual private release, no Vision, no private projection, rights, revision and fresh base",async t=>{
  const reviews=new LocalReviews();
  const f=await fixture(t,"private",1,false,reviews);
  let d=await f.edit(f.draft,"local");
  assert.equal((await f.call("review",token(d))).statusCode,400);
  const {works,cover,...fields}=answer(1);
  for(const [field,value] of Object.entries(fields))
    d=await f.edit(d,"metadata",{...manual,field,value});
  for(const field of ["title","alt","tags","hair","light"] as const)
    d=await f.edit(d,"metadata",{...manual,target:1,field,value:works[0][field]});
  assert.equal(f.calls.length,0);
  assert.doesNotMatch(JSON.stringify(projection(d)),/SECRET|seed|sha256|original|feedback/i);
  assert.equal((await f.call("approve",{...token(d),...confirmations})).statusCode,409);
  await f.edit(d,"review");
  for(const patch of [{rights:false},{publicOnly:false},{publicOnly:"true"},{extra:1}]){
    assert.equal((await f.call("approve",{...token(d),...confirmations,...patch})).statusCode,400);
  }
  reviews.base="b".repeat(40);
  assert.equal((await f.call("approve",{...token(d),...confirmations})).statusCode,409);
  await f.edit(d,"review");
  const approvals=await Promise.all([1,2].map(()=>f.call("approve",{...token(d),...confirmations})));
  assert.deepEqual(approvals.map(r=>r.statusCode).sort(),[200,409]);
  await f.restart();
  d=(await f.call("open",{draftId:d.draftId})).json().draft;
  assert.equal(d.approval!.content,fingerprint(d));
  reviews.base="c".repeat(40);
  d=(await f.call("open",{draftId:d.draftId})).json().draft;
  assert.equal(d.approval,null);
});

test("NS-049D bulk acceptance preserves edits, review invalidation, order and deletion",async t=>{
  const f=await fixture(t,"public",2,false,new LocalReviews());
  let d=await f.edit(f.draft,"local");
  d=await f.edit(d,"vision",vision);
  d=await f.edit(d,"metadata",manual);
  d=await f.edit(d,"accept",{target:1});
  assert.ok(d.metadata!.works[1].fields.alt.manual);
  assert.ok(d.metadata!.works[2].fields.alt.vision);
  d=await f.edit(d,"accept",{target:0});
  assert.equal(d.metadata!.fields.title.manual,manual.value);
  for(const [action,values] of [
    ["date",{publishedAt:"2026-04-04"}],["cover",{frame:1}],
    ["metadata",{...manual,field:"portrait",target:1,value:[.55,.22]}],
    ["metadata",{...manual,value:"Blue Lake"}],["reorder",{frame:1,index:1}]
  ] as const){
    await f.edit(d,"review");
    d=await f.edit(d,"approve",confirmations);
    assert.ok(d.approval);
    d=await f.edit(d,action,values);
    assert.equal(d.approval,null);
  }
  assert.deepEqual(projection(d).works.map(w=>w.scene),[2,1]);
  await f.edit(d,"review");
  await f.edit(d,"dismiss");
  assert.equal((await f.call("approve",{...token(d),...confirmations})).statusCode,409);
  await f.edit(d,"review");
  d=await f.edit(d,"approve",confirmations);
  await rm(join(f.folder,"scene-01.png"));
  const stale=(await f.call("open",{draftId:d.draftId})).json().draft;
  assert.equal(stale.approval,null);
  assert.equal(stale.status,"blocked");
});

test("NS-049D production report must agree on projection, order, output geometry and downloaded bytes",async t=>{
  const f=await fixture(t,"public",1);
  const local=await f.edit(f.draft,"local");
  const d=await f.edit(local,"vision",vision);
  const q=projection(d),base="a".repeat(40);
  const assets=["thumb","preview","download"].map(role=>({
    url:"./releases/river/night-v1-"+role+".webp",bytes:100,sha256:"a".repeat(64)
  }));
  const xy=(k:string)=>(effective(d.metadata!.works[1].fields[k]) as number[]).map(n=>Math.round(n*100)+"%").join(" ");
  const item={...q.works[0],id:5,portrait:xy("portrait"),landscape:xy("landscape"),
    variants:{thumb:assets[0],preview:assets[1],download:{...assets[2],width:840,height:1100}}};
  const url="http://127.0.0.1:8123/"+ "b".repeat(48)+"/";
  const report={entry:{release:{...q,cover:5},works:[item]},assets,bytes:300,base,reviewId:"c".repeat(64),
    frames:[{id:5,crops:catalog.ratios.map(n=>({ratio:"9:"+n,...crop(840,1100,9/n,[.4,.2],true)}))}],
    preview:{url,release:url+"#/collections/river",expiresAt:new Date(Date.now()+60000).toISOString()}} as unknown as Review;
  verifyReview(d,report,base);
  const changes:((r:Review)=>void)[]=[
    r=>r.frames[0].crops[0].x++,r=>r.entry.works[0].title="Changed",r=>r.entry.release.cover++,
    r=>r.assets[2].bytes++,r=>r.bytes++,r=>r.preview.url="https://example.org/",r=>r.base="b".repeat(40),
    r=>r.entry.works[0].variants.download.height++,r=>r.preview.expiresAt="2000-01-01"
  ];
  for(const change of changes){
    const altered=structuredClone(report);
    change(altered);
    assert.throws(()=>verifyReview(d,altered,base));
  }
});

test("NS-049D reopening a preview checks main without rebuilding and discards a stale session",async t=>{
  const reviews=new LocalReviews();
  const f=await fixture(t,"public",2,false,reviews);
  const d=await f.edit(await f.edit(f.draft,"local"),"vision",vision);
  await f.edit(d,"review");
  const resume=()=>f.call("resume",{...token(d),reviewId:confirmations.reviewId});
  const valid=await resume();
  assert.equal(valid.statusCode,200,valid.body);
  assert.equal(valid.json().review.reviewId,confirmations.reviewId);
  reviews.base="b".repeat(40);
  assert.notEqual((await resume()).statusCode,200);
  reviews.base="a".repeat(40);
  assert.notEqual((await f.call("approve",{...token(d),...confirmations})).statusCode,200);
});

for(const scenario of ["missing","replaced","damaged","contract","expired","stopped","restart","other tab","offline"]){
  test("NS-049D resume fails closed: "+scenario,async t=>{
    const reviews=new LocalReviews();
    const f=await fixture(t,"public",1,false,reviews);
    const d=await f.edit(await f.edit(f.draft,"local"),"vision",vision);
    await f.edit(d,"review");
    const file=join(f.folder,"scene-01.png");
    switch(scenario){
      case "missing":await rm(file);break;
      case "replaced":await writeFile(file,await png("green"));break;
      case "damaged":await writeFile(file,"invalid");break;
      case "contract":await changeCatalog(f.root);break;
      case "expired":reviews.expire(d.draftId);break;
      case "stopped":reviews.available=false;break;
      case "restart":await f.restart();break;
      case "other tab":await f.edit(d,"metadata",manual);break;
      case "offline":reviews.current=async()=>{throw new DraftError("GitHub недоступен.");};break;
    }
    const result=await f.call("resume",{...token(d),reviewId:confirmations.reviewId});
    assert.ok([400,409,410,422].includes(result.statusCode),result.body);
    assert.ok(!result.json().review);
    assert.equal(reviews.active(),0);
    if(scenario==="offline"){
      reviews.current=async()=>true;
      await f.edit(d,"review");
      await f.edit(d,"approve",confirmations);
    }
  });
}

test("NS-049D successful resume cannot authorize a later changed source or main",async t=>{
  const reviews=new LocalReviews();
  const f=await fixture(t,"public",1,false,reviews);
  const d=await f.edit(await f.edit(f.draft,"local"),"vision",vision);
  const params={...token(d),reviewId:confirmations.reviewId};
  await f.edit(d,"review");
  assert.notEqual((await f.call("resume",{...params,reviewId:"wrong"})).statusCode,200);
  assert.equal((await f.call("resume",params)).statusCode,200);
  reviews.base="b".repeat(40);
  assert.equal((await f.call("approve",{...token(d),...confirmations})).statusCode,409);
  await f.edit(d,"review");
  assert.equal((await f.call("resume",params)).statusCode,200);
  await writeFile(join(f.folder,"scene-01.png"),await png("red"));
  assert.equal((await f.call("approve",{...token(d),...confirmations})).statusCode,409);
  assert.equal(reviews.active(),0);
});

test("NS-049D one resume per draft, independent confirmation and concurrent edit",async t=>{
  const reviews=new LocalReviews();
  const f=await fixture(t,"public",1,false,reviews);
  const d=await f.edit(await f.edit(f.draft,"local"),"vision",vision);
  await f.edit(d,"review");
  const resume=()=>f.call("resume",{...token(d),reviewId:confirmations.reviewId});
  let calls=0;
  reviews.current=async()=>{
    calls++;
    assert.equal((await resume()).statusCode,409);
    await f.edit(d,"metadata",manual);
    return true;
  };
  assert.notEqual((await resume()).statusCode,200);
  assert.equal(calls,1);
  assert.equal(reviews.active(),0);
  assert.equal((await f.call("open",{draftId:d.draftId})).json().draft.metadata.fields.title.manual,manual.value);
});

test("NS-049D real loopback preview must respond, missing capabilities fail closed",async t=>{
  const {createServer}=await import("node:http");
  const server=createServer((_,res)=>res.end("preview"));
  await new Promise<void>(ok=>server.listen(0,"127.0.0.1",ok));
  t.after(()=>{if(server.listening)server.close();});
  const address=server.address();
  assert.ok(address && typeof address==="object");
  class Probe extends Reviews {
    check(url:string){return this.reachable({preview:{url}} as Review,new AbortController().signal);}
  }
  const f=await fixture(t,"public",1,true);
  const reviews=new Probe(f.root);
  const url="http://127.0.0.1:"+address.port+"/";
  assert.equal(await reviews.check(url),true);
  await new Promise<void>(ok=>server.close(()=>ok()));
  assert.equal(await reviews.check(url),false);
  await assert.rejects(reviews.current(f.draft,"a".repeat(40),new AbortController().signal),DraftError);
});
test("NS-049E publish atomically consumes a live review, protects edits and handles a replay",async t=>{
  const reviews=new LocalReviews();
  const f=await fixture(t,"public",2,false,reviews);
  const d=await f.edit(await f.edit(f.draft,"local"),"vision",vision);
  await f.edit(d,"review");
  const payload={...token(d),...confirmations,mode:"manual"};
  assert.equal((await f.call("publish",{...payload,mode:"invalid"})).statusCode,400);
  await f.edit(d,"review");
  const race=await Promise.all([f.call("publish",payload),f.call("publish",payload)]);
  assert.deepEqual(race.map(r=>r.statusCode).sort(),[200,409]);
  const stored=(await f.call("publish",payload)).json().draft;
  assert.equal(stored.approval.mode,"manual");
  assert.equal(stored.approval.revision,d.revision);
  assert.equal(stored.revision,d.revision+1);
  assert.equal((await f.call("publish",{...payload,mode:"auto"})).statusCode,409);
  assert.equal((await f.call("delete",token(stored))).statusCode,409);
  assert.equal((await f.call("date",{...token(stored),publishedAt:"2026-03-04"})).statusCode,409);
  await f.restart();
  assert.equal((await f.call("open",{draftId:d.draftId})).json().draft.approval.mode,"manual");
});
test("NS-049E old approval cannot grant automatic merge",async t=>{
 const f=await fixture(t,"public",2,false,new LocalReviews());
 const d=await f.edit(await f.edit(f.draft,"local"),"vision",vision);
 await f.edit(d,"review");
 const old=await f.edit(d,"approve",confirmations);
 assert.equal(old.approval?.mode,undefined);
 assert.notEqual((await f.call("publish",{...token(old),...confirmations,mode:"auto"})).statusCode,200);
});

test("NS-065 API: fresh reservation after main change, slug conflict, restart and explicit new approval",async t=>{
  const reviews=new LocalReviews();
  let sha="b".repeat(40), collision=false;
  const remote=new class extends GitHub {
    override async inspect(){return {}}
    override async api(_:AbortSignal,path:string){
      if(sha===reviews.base)throw Error("offline after enqueue");
      return path?{sha}:true;
    }
  }();
  const original=reviews.prepare.bind(reviews);
  reviews.prepare=async (d:ReleaseDraft,...args:unknown[])=>{
    // Stub the site's reservation check, including a withdrawn number.
    const reserved=reviews.base.startsWith("a")?0:1;
    const saved=args[1] as string | undefined;
    const number=saved?JSON.parse(saved).number:reserved+1;
    if(number<=reserved || collision)throw new DraftError("IDENTITY_CONFLICT");
    const result=await original(d);
    const id=10001+(number-1)*2;
    result.identity=JSON.stringify({number,slug:"river",items:[{id}]});
    reviews.assigned=()=>result.identity;
    Object.assign(result.review.entry,{works:[{id,variants:{}}]});
    Object.assign(result.review,{assets:[],frames:[{id,crops:[]}],reviewId:reviews.base[0].repeat(64)});
    return result;
  };
  const f=await fixture(t,"public",1,false,reviews,remote);
  const d=await f.edit(await f.edit(f.draft,"local"),"vision",vision);
  await f.edit(d,"review");
  const send=(draft:ReleaseDraft,id:string)=>f.call("publish",{...token(draft),...confirmations,mode:"manual",reviewId:id.repeat(64)});
  const first=await send(d,"a");
  assert.equal(first.statusCode,200,first.body);
  const open=async()=> (await f.call("open",{draftId:d.draftId})).json().draft as ReleaseDraft;
  const waiting=await open();
  assert.equal(waiting.approval,null);
  assert.deepEqual(waiting.metadata,d.metadata);
  await f.restart();
  reviews.base=sha;
  await assert.rejects(Reflect.apply(reviews.prepare,reviews,[waiting,null,'{"number":1}']),/IDENTITY_CONFLICT/);
  collision=true;
  assert.equal((await f.call("review",token(waiting))).statusCode,400);
  assert.deepEqual((await open()).picks,d.picks);
  collision=false;
  const fresh=await f.call("review",token(waiting));
  assert.equal(fresh.statusCode,200,fresh.body);
  assert.match(fresh.json().changes.join(" "),/10001.*10003/);
  assert.equal((await send(waiting,"a")).statusCode,409);
  await f.edit(waiting,"review");
  reviews.base=sha="c".repeat(40);
  assert.equal((await send(waiting,"b")).statusCode,409);
  await f.edit(waiting,"review");
  // Change main after the first SHA check, while the preview is being probed.
  reviews.reachable=async()=>{reviews.base=sha="d".repeat(40);return true;};
  assert.equal((await send(waiting,"c")).statusCode,409);
  assert.deepEqual(await open(),waiting);
  await f.edit(waiting,"review");
  const renewed=await send(waiting,"d");
  assert.equal(renewed.statusCode,200,renewed.body);
  assert.equal(renewed.json().draft.approval.base,sha);
  assert.notEqual(renewed.json().publicationId,first.json().publicationId);
  assert.equal((await send(waiting,"d")).json().publicationId,renewed.json().publicationId);
});
