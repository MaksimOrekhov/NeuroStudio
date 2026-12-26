import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { reliabilityEnv } from "./fixtures/reliability.ts";
import { planV3 } from "./fixtures/strictPlan.ts";
import { compileScenes } from "../src/sceneRules.ts";
import { ANIMA_NEGATIVE, executablePrompt } from "../src/negativePrompt.ts";
import { applyParams } from "../src/comfy.ts";
import { loadSource, reserve, runRegeneration } from "../src/regenerate.ts";
import { negativeLabels } from "../web/src/preview.ts";

for (const [kind, override, source, expected] of [
  ["standard", undefined, "standard", ANIMA_NEGATIVE],
  ["manual", "  custom\ntext ", "manual", "  custom\ntext "],
  ["same-as-standard", ANIMA_NEGATIVE, "manual", ANIMA_NEGATIVE],
  ["explicit-empty", "", "empty", ""],
  ["legacy", undefined, "legacy", ""],
  ["lost", ANIMA_NEGATIVE, "unknown", ANIMA_NEGATIVE],
] as const) for (const edit of [false,true]) {
  test("NS-064 negative provenance "+kind+" / "+(edit?"positive edit":"unchanged"), async t => {
    const e = await reliabilityEnv(t);
    const id = "Lab";
    const dir = await e.make(id);
    const file = (name:string) => join(dir,name+".json");
    const positive = planV3().frames[0].positive;
    const graph = applyParams(e.graph,{positive,negative:expected,seed:12,filenamePrefix:"lab"});
    const original = JSON.stringify({ graph, negativeOverride:override,
      sourceVariant:kind==="lost" ? 1 : undefined,
      artRequirements:kind==="legacy" ? undefined : compileScenes("",{count:1}).contract });
    await writeFile(file("scene-01-v02"),original);
    const api = async (n:number) => (await e.get("/api/collections/Lab/frames/1/variants/"+n+"/prompt")).negativeSource;
    const read = async (name:string) => JSON.parse(await readFile(file(name),"utf8"));
    const sources = [await api(2)];
    const states = [];
    for (const n of [2,3]) {
      const src = await loadSource(e.collectionsDir,id,1,n);
      const text = edit && n===2 ? "  Exact manual\npositive  " : undefined;
      const r = await reserve(e.collectionsDir,id,src,text);
      const pending = await read(r.name);
      assert.equal(pending.graph["90:75"].inputs.text,expected);
      if (edit) assert.equal(pending.artRequirements,undefined);
      let submitted;
      await runRegeneration({r,client:{...e.client,
        submit:async (g,_,negative) => {
          assert.equal(negative,expected);
          assert.equal(executablePrompt(g,negative).graph["90:75"].inputs.text,expected);
          return e.client.submit();
        },
        waitForImages:async () => {
          submitted = (await read(r.name)).negativeSource;
          return e.client.waitForImages();
        },
      }});
      const saved = await read(r.name);
      assert.equal(saved.graph["90:75"].inputs.text,expected);
      assert.equal(saved.graph["90:77"].inputs.text,edit?"  Exact manual\npositive  ":positive);
      states.push(pending.negativeSource,submitted,saved.negativeSource);
      sources.push(await api(n+1));
    }
    assert.equal(await readFile(file("scene-01-v02"),"utf8"),original);
    console.log(kind,edit?"edited":"same",sources.join(" -> "),"graph text verified twice");
    assert.deepEqual(sources,[source,source,source]);
    assert.deepEqual(states,Array(6).fill(source));
    assert.ok(negativeLabels[source as keyof typeof negativeLabels]);
  });
}
