import test from "node:test";
import assert from "node:assert/strict";
import {ANIMA_NEGATIVE,repeatNegative} from "../src/negativePrompt.ts";
import {adaptNegative} from "../src/poseNegative.ts";
test("adapt only an exact 3D conflict and preserve historical repeats and overrides",()=>{
 const c={pose:"elegant-walk",revision:1,view:"main",pack:"studio-pilot"};
 for(const text of ["",ANIMA_NEGATIVE,"one leg forward"])assert.equal(adaptNegative(c,text,true).applied,text);
 const r=adaptNegative(c,ANIMA_NEGATIVE,false);
 assert.equal(r.applied,ANIMA_NEGATIVE.replace(", one leg forward",""));
 assert.equal(repeatNegative({negativeSource:"standard",negativeInput:r.applied}).text,r.applied);
 for(const other of [{...c,revision:9},{...c,pose:"dreaming"},{...c,view:"unknown"}])
  assert.equal(adaptNegative(other,ANIMA_NEGATIVE,false).applied,ANIMA_NEGATIVE);
});
