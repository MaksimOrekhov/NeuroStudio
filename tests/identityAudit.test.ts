import test from "node:test";
import assert from "node:assert/strict";
import {identityAudit} from "../src/identityAudit.ts";
const audit=(...lines:string[])=>identityAudit(lines.map((positive,frame)=>({frame,positive})));
test("same heroine flags changes in final texts without treating lighting as hair",()=>{
  assert.deepEqual(audit("chin-length copper-red bob, green almond-shaped eyes","copper bob, blue light, green eyes","a golden necklace").review,[]);
  assert.deepEqual(audit("chin-length copper bob, green eyes","waist-length black hair, blue eyes").review,["hair","eyes","length"]);
  assert.deepEqual(audit("black hair and silver hair","blond hair").review,[]);
});
