import test from "node:test";
import assert from "node:assert/strict";
import { downloadSize, pan, unit, validDate } from "../src/releaseReview.ts";
import { crop, type Point } from "../src/releaseMetadata.ts";

test("release editor: desktop drag inverts CSS, locks the unmovable axis and preserves portrait", () => {
  const start: Point = [0.46, 0.03];
  assert.deepEqual(pan(1440, 2176, 16 / 9, start, [1, 0.9], false), [0.46, 0]);
  assert.deepEqual(pan(1440, 2176, 16 / 9, start, [-0.3, -4], false), [0.46, 1]);
  assert.deepEqual(start, [0.46, 0.03]);
  assert.deepEqual(pan(1920, 1080, 16 / 9, start, [0.5, 0.5], false), start);
  assert.deepEqual(pan(3000, 1000, 16 / 9, start, [0.8, 0.4], false), [0, 0.03]);
  assert.deepEqual(crop(1440, 2176, 16 / 9, start, false), { x: 0, y: 41, width: 1440, height: 810 });
});

test("portrait drag starts from actual bounded rectangle with production offset", () => {
  for (const tall of [19.5, 20, 16, 18]) {
    const aspect = 9 / tall;
    const start: Point = [0, 0.24];
    const moved = pan(1440, 2176, aspect, start, [-0.1, 0.7], true);
    assert.equal(moved[1], start[1]);
    const r = crop(1440, 2176, aspect, moved, true);
    assert.ok(Math.abs(r.x - 0.1 * r.width) < 8);
    assert.equal(r.y, 0);
    const vertical = pan(900, 3000, aspect, [0.3, 0.99], [0.2, 0.1], true);
    const rect = crop(900, 3000, aspect, vertical, true);
    assert.ok(Math.abs(rect.y - (3000 - 1.1 * rect.height)) <= 15);
    assert.equal(vertical[0], 0.3);
  }
  assert.equal(unit(-0.02), 0);
  assert.equal(unit(0.247), 0.25);
  assert.equal(unit(1.1), 1);
});

test("download-size limits, long edge and valid publication dates", () => {
  const ratios = [19.5, 20, 16, 18];
  assert.deepEqual(downloadSize(1440, 2560, ratios), { width: 1440, height: 2560 });
  assert.deepEqual(downloadSize(5120, 5120, ratios), { width: 4000, height: 4000 });
  for (const [w, h] of [
    [4200, 8400],
    [700, 13000],
    [8000, 4000],
  ]) {
    const s = downloadSize(w, h, ratios);
    assert.ok(s.width * s.height <= 16e6);
    for (const t of ratios) {
      const r = crop(s.width, s.height, 9 / t, [0.4, 0.3], true);
      assert.ok(r.width * r.height <= 12e6 && r.height <= 8192);
    }
  }
  assert.ok(validDate("2028-02-29"));
  for (const d of ["2026-02-29", "2026-09-31", "2026-2-2", null, 20260403]) assert.ok(!validDate(d));
});

test("release canvas renders the active crop, all contract ratios and keyboard focus", async (t) => {
  const { createServer } = await import("vite");
  const { h } = await import("vue");
  const { renderToString } = await import("vue/server-renderer");
  const vite = await createServer({
    root: "web",
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
    appType: "custom",
  });
  t.after(() => vite.close());
  const component = (await vite.ssrLoadModule("/src/components/ReleaseCanvas.vue")).default;
  const html = await renderToString(
    h(component, {
      work: {
        width: 1440,
        height: 2176,
        center: [0.5, 0.4],
        fields: { portrait: { local: [0.42, 0.3] }, landscape: { local: [0.5, 0.4] } },
      },
      src: "/local.png",
      title: "Silver moon",
      disabled: false,
      ratios: [19.5, 20, 16, 18, 21],
    }),
  );
  for (const label of ["Clean", "Lock", "Home", "9:21", "1004 × 2176", "Сравнить", 'tabindex="0"', "Фокус Vision"])
    assert.ok(html.includes(label), label);
});

test("preview locks content controls and dragging but keeps navigation available", async t=>{
  const {createServer}=await import("vite");
  const {h}=await import("vue");
  const {renderToString}=await import("vue/server-renderer");
  const vite=await createServer({root:"web",server:{middlewareMode:true,hmr:false,watch:null},
    optimizeDeps:{noDiscovery:true,include:[]},appType:"custom"});
  t.after(()=>vite.close());
  const component=(await vite.ssrLoadModule("/src/components/ReleaseMetadata.vue")).default;
  const work={width:1440,height:2176,center:[.5,.4],warnings:[],dominant:[],accents:[],
    fields:{portrait:{local:[.4,.4]},landscape:{local:[.5,.5]}}};
  const picks=[{frame:1,variant:1},{frame:2,variant:1}];
  const view={draft:{picks,collectionId:"test",cover:2,metadata:{
    state:"partial",works:{1:work,2:work},fields:{},stats:{at:"2026-01-01",ms:0}
  }},options:picks.map(p=>({...p,image:"scene-0"+p.frame+".png"}))};
  for(const editable of [true,false]){
    const html=await renderToString(h(component,{view,editable}));
    const button=(label:string)=>html.match(new RegExp("<button([^>]*)>"+label+"</button>"))?.[1];
    for(const label of ["Заменить кадр","☆ На обложку"]){
      assert.ok(button(label));
      assert.equal(button(label)!.includes("disabled"),!editable);
    }
    for(const label of ["Лента","Поля","Clean","Home","Lock"]){
      assert.ok(button(label));
      assert.ok(!button(label)!.includes("disabled"));
    }
    const tile=html.match(/<button[^>]+aria-label="Кадр 1"[^>]*>/)?.[0];
    assert.ok(tile && !tile.includes("disabled"));
    assert.ok(tile.includes('draggable="'+editable+'"'));
  }
});
