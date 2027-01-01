import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import {scan,assess} from "../server/localQuality.ts";
for(const [scene,from,to] of [["snow","#acd6ef","#fff"],["studio","#f0f0f0","#ffffff"],["night","#030415","#282745"],["sky","#68a8f0","#fff"],["white dress","#fff","#b8b8b8"],["gradient","#222","#ddd"],["black panel","#000","#000"]] as const){
test("QC synthetic scene "+scene,async()=>{
const source=Buffer.from(`<svg width="1280" height="720" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="l" x2="0" y2="1"><stop stop-color="${from}"/><stop offset="100%" stop-color="${to}"/></linearGradient></defs><rect width="1280" height="720" fill="url(#l)"/><circle cx="640" cy="150" r="95" fill="#ca9175"/><path d="M566 240H714L872 680H400Z" fill="${scene==="white dress"?"white":"#86507e"}"/>${scene==="black panel"?'<rect width="500" height="720" fill="#111e36"/>':''}</svg>`);
const [r]=await scan([{file:scene,profile:"desktop"}],()=>sharp(source).png().toBuffer());
assert.equal(assess(r.flags.filter(f=>f.code!=="format"),"skip").skip,scene==="black panel")
})
}
