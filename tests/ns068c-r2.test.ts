import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { computed, ref } from "vue";
import { desktopRows } from "../web/src/desktopSelection.ts";
import { DesktopStore } from "../server/desktopExport.ts";
import { desktopRoutes } from "../server/desktopRoutes.ts";

const first = "scene-01-v01.png", second = "scene-01-v02.png", third = "scene-01-v03.png";
function collection(selections: Record<string, number> = {}) {
  const frames = [first, second, third].map((image, i) => ({ frame: 1, variant: i + 1, image }));
  return { id: "desktop", frames, selections };
}

test("NS-068C R2 automatic choice follows changed and cleared Best on reopen", () => {
  const c = collection({1:1});
  let rows = desktopRows(c);
  assert.equal(rows[0].file, first);
  c.selections[1] = 2;
  rows = desktopRows(c, rows);
  assert.equal(rows[0].file, second);
  delete c.selections[1];
  assert.equal(desktopRows(c, rows)[0].file, first);
});

test("NS-068C R2 Best assigned after initial fallback, missing Best skipped", () => {
  const c = collection();
  const rows = desktopRows(c);
  assert.equal(rows[0].file, first);
  c.selections[1] = 3;
  assert.equal(desktopRows(c, rows)[0].file, third);
  c.frames = [c.frames[1]];
  assert.equal(desktopRows(c, rows)[0].file, second);
});

test("NS-068C R2 explicitly pinning even the automatic file survives a Best change", () => {
  const c = collection({1:2});
  const rows = desktopRows(c);
  rows[0].manual = second;
  c.selections[1] = 1;
  const [row] = desktopRows(c, rows);
  assert.equal(row.file, second);
  row.manual = "";
  assert.equal(row.file, first);
  assert.deepEqual(c.selections, {1:1});
  c.selections[1] = 3;
  assert.equal(desktopRows(c, [row])[0].file, third);
});

for (const best of [2, 0]) {
  test("NS-068C R2 removed manual choice clears permanently, Best=" + best, () => {
    const c = collection(best ? {1:best} : {});
    const rows = desktopRows(c);
    rows[0].manual = third;
    const reduced = desktopRows({...c, frames:c.frames.slice(0,2)}, rows);
    assert.equal(reduced[0].manual, "");
    assert.equal(reduced[0].file, best ? second : first);
    assert.equal(desktopRows(c, reduced)[0].file, reduced[0].file);
  });
}

test("NS-068C R2 independent rows preserve inclusion and methods through reordering", () => {
  const c = collection();
  c.frames.push({frame:2,variant:1,image:"scene-02-v01.png"},{frame:2,variant:2,image:"scene-02-v02.png"});
  const rows = desktopRows(c);
  Object.assign(rows[0], {manual:third, method:"classic", enabled:false});
  rows[1].method = "off";
  c.selections = {1:2,2:2};
  c.frames.reverse();
  assert.deepEqual(desktopRows(c, rows).map(r=>[r.file,r.enabled,r.method]),
    [["scene-02-v02.png",true,"off"],[third,false,"classic"]]);
});

test("NS-068C R2 equal filenames in another collection never inherit manual preferences", () => {
  const c = collection();
  const rows = desktopRows(c);
  rows[0].manual = third;
  assert.equal(desktopRows({...c,id:"other",selections:{1:2}},rows)[0].file, second);
});

test("NS-068C R2 selection after preparation changes download and actual ZIP bytes", async t => {
  const root = await mkdtemp(join(tmpdir(),"ns068c-r2-"));
  const c = collection({1:1});
  const dir = join(root,"collections"), folder = join(dir,c.id);
  const app = Fastify();
  t.after(async () => { await app.close(); await rm(root,{recursive:true,force:true}); });
  await mkdir(folder,{recursive:true});
  // Opaque fixtures for the real download and ZIP routes. Chrome verifies PNG hashes.
  const bytes = (image: string) => Buffer.from("payload-for-" + image + "-end");
  for (const f of c.frames) await writeFile(join(folder,f.image),bytes(f.image));
  await writeFile(join(folder,"collection.json"), JSON.stringify({
    status:"done", frameCount:1, generation:{resolutionProfile:"desktop"},
    frames:c.frames.map(f=>({...f,png:f.image,status:"done"})),
  }));
  desktopRoutes(app,new DesktopStore(dir,undefined,async()=>{}),()=>false);
  const url = "/api/collections/desktop/desktop";
  const rows = ref(desktopRows(c));
  const ready = ref<Record<string,string>>({});
  const current = computed(()=>ready.value[rows.value[0].file]);
  async function prepare() {
    const file = rows.value[0].file;
    const res = await app.inject({method:"POST",url,payload:{file,kind:"qhd"}});
    assert.equal(res.statusCode,200);
    ready.value[file] = res.json().ref;
  }
  async function verify(want: string, unwanted: string) {
    const path = url+"?refs="+encodeURIComponent(current.value);
    const single = await app.inject(path);
    assert.deepEqual(single.rawPayload,bytes(want));
    const zip = await app.inject(path+"&zip=1");
    assert.equal(zip.statusCode,200);
    assert.equal(zip.rawPayload.toString("ascii",0,2),"PK");
    assert(zip.rawPayload.includes(bytes(want)));
    assert(!zip.rawPayload.includes(bytes(unwanted)));
  }
  await prepare();
  c.selections[1] = 2;
  rows.value = desktopRows(c,rows.value);
  assert.equal(current.value, undefined);
  await prepare();
  await verify(second,first);
  rows.value[0].manual = first;
  await verify(first,second);
  rows.value[0].manual = "";
  await verify(second,first);
});
