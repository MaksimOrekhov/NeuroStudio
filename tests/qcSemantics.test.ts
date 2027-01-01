import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import {assess,qualityChecks,scan} from "../server/localQuality.ts";
import {concerns,faces} from "../server/semanticQuality.ts";

const png=()=>sharp({create:{width:160,height:128,channels:3,background:"#807166"}}).png().toBuffer();
const box={x:.4,y:.3,w:.1,h:.12,confidence:.9,votes:4};

test("a complete PNG is independent of evidence about its content",async()=>{
 const good=await png();
 const corrupt=Buffer.from(good);
 corrupt[corrupt.length-1]^=1;
 const files=[good,corrupt,good.subarray(0,-1),good.subarray(0,-12)];
 const rows=await scan(files.map((_,i)=>({file:String(i),scenery:true})),async i=>files[i]);
 assert.deepEqual(rows[0].checks,{technical:"Pass",background:"Warning",face:"Not Checked",
  composition:"Not Checked",pose:"Not Checked",anatomy:"Not Checked",artistic:"Not Checked"});
 for(const r of rows.slice(1)){
  assert.equal(r.checks.technical,"Failed");
  assert.equal(r.checks.background,"Not Checked");
  assert.equal(assess(r.flags,"always").skip,true);
 }
});

test("composition warnings distinguish a map or face from actual limbs",()=>{
 assert.equal(qualityChecks([],undefined,true).composition,"Partial");
 assert.equal(qualityChecks([{code:"screen"}]).composition,"Warning");
 assert.equal(qualityChecks([],[]).face,"Unknown");
 assert.equal(qualityChecks([],null).face,"Unknown");
 assert.equal(qualityChecks([],[box]).face,"Partial");
 for(const profile of ["desktop","wallpaper"]){
  const found=[{...box,y:.86}];
  assert.deepEqual(concerns(found,profile).map(f=>f.code),["face-edge"]);
  const checks=qualityChecks(concerns(found,profile),found);
  assert.equal(checks.composition,"Warning");
  assert.equal(checks.anatomy,"Not Checked");
 }
});

test("ambiguous neighbour is inspectable but never used as a matching head or duplicate",()=>{
 const found=[box,{...box,x:.03,y:.11,uncertain:true}];
 const flags=concerns(found,"wallpaper",[.08,.17]);
 assert.deepEqual(flags.map(f=>f.code),["unknown","head-shift"]);
 assert.equal(qualityChecks(flags,found).face,"Unknown");
 assert.equal(assess(concerns(found),"warn").level,"Unknown");
 assert.equal(qualityChecks(concerns([box,box]),[box,box]).face,"Warning");
});

test("missing and crashed optional detector cannot fail a valid PNG",async t=>{
 const old={...process.env};
 t.after(()=>{process.env=old});
 process.env.NEUROSTUDIO_SEMANTIC_QC="1";
 const bytes=await png();
 for(const [python,model] of [["",""],[process.execPath,""],["missing-neurostudio-python","model"],[process.execPath,"invalid"]]){
  process.env.NEUROSTUDIO_QC_PYTHON=python;
  process.env.NEUROSTUDIO_QC_YUNET=model;
  assert.equal(await faces(bytes),null);
  const [r]=await scan([{file:"a"}],async()=>bytes);
  assert.equal(r.checks.technical,"Pass");
  assert.equal(r.checks.face,"Unknown");
  assert.equal(assess(r.flags,"warn").skip,false);
 }
});
