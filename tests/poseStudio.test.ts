import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import {
  assign,
  blank,
  choose,
  copy,
  clearAssignments,
  hasAssignments,
  toggleLock,
  setView,
  preferred,
  upgrade,
  validDraft,
  crop,
  layout,
  matches,
  profiles,
  resize,
  resolve,
  validate,
  warnings,
  type Catalog,
} from "../web/src/poses/core.ts";
const base = "web/public/poses/";
const catalog: Catalog = validate(
  JSON.parse(readFileSync(base + "catalog.json", "utf8")),
);
const first = catalog.poses[0];
test("NS-094 complete portable pilot and hash verification", () => {
  assert.equal(catalog.poses.length, 12);
  const files = new Set<string>();
  for (const [i, p] of catalog.poses.entries()) {
    assert.equal(p.views.length, 3);
    for (const v of p.views) {
      if (i >= 8) {
        assert.equal(v.anima, false);
        assert.equal(v.art, "experimental");
      }
      assert.ok(
        resolve(catalog, {
          ...choose(catalog, p),
          view: v.id,
          profile: v.default,
        }),
      );
      for (const [key, file] of Object.entries(v.files)) {
        const data = readFileSync(base + file);
        assert.equal(
          createHash("sha256").update(data).digest("hex"),
          file.split(".")[0],
        );
        if (["rgb", "outline"].includes(key))
          assert.deepEqual(
            [data.readUInt32BE(16), data.readUInt32BE(20)],
            profiles[v.default].control,
          );
        else assert.equal(data.toString("ascii", 8, 12), "WEBP");
        files.add(file);
      }
    }
  }
  assert.equal(files.size, 180);
});
test("NS-042 search, stars, malformed pack and 100 ID fixture", () => {
  const fixture = validate({
    ...catalog,
    poses: Array.from({ length: 100 }, (_, i) => ({
      ...first,
      id: "p" + i,
      name: "Test " + i,
    })),
  });
  assert.equal(
    fixture.poses.filter((p) => matches(p, "test 52", "favorite", ["p52"]))
      .length,
    1,
  );
  assert.equal(
    fixture.poses.filter((p) => matches(p, "", "lying", [])).length,
    0,
  );
  const broken = copy(catalog);
  broken.poses[0].views[0].files.full = "../other";
  assert.throws(() => validate(broken));
  assert.throws(() => validate({ ...catalog, poses: [first, first] }));
});
test("NS-095 resize, reorder, isolation and removing hidden bindings on explicit clear", () => {
  const d = blank(4),
    id = d.scenes[3].id;
  const c = choose(catalog, first);
  assign(d, id, c);
  resize(d, 1);
  resize(d, 16);
  d.scenes.reverse();
  assert.equal(d.scenes.find((s) => s.id === id)?.choice?.pose, c.pose);
  const working = copy(d);
  assign(working, id, { ...c, view: "alt-a" });
  assert.equal(d.scenes.find((s) => s.id === id)?.choice?.view, "main");
  resize(d, 1);
  assert.equal(hasAssignments(d), false);
  clearAssignments(d);
  resize(d, 16);
  assert.ok(d.scenes.every((s) => !s.choice && !s.locked));
  assert.throws(() => assign(d, "stale", c));
});
test("NS-095 manual state follows visible assignments and locks version independently", () => {
  const d = blank(16);
  assert.equal(hasAssignments(d), false);
  const scene = d.scenes[0];
  assign(d, scene.id, choose(catalog, first));
  const before = copy(d);
  toggleLock(d, scene.id);
  assert.equal(hasAssignments(d), true);
  assert.deepEqual(scene.choice, before.scenes[0].choice);
  assert.equal(scene.locked, false);
  assert.equal(d.generation, before.generation + 1);
  assign(d, scene.id);
  assert.equal(hasAssignments(d), false);
});
test("NS-099 default mobile margin, zero, alternative cameras and portrait crop", () => {
  const c = choose(catalog, first);
  const v = first.views[0];
  setView(c, v, "mobile");
  assert.equal(c.top, .25);
  c.top = 0;
  setView(c, v, "desktop");
  setView(c, first.views[1], "mobile");
  assert.equal(c.top, 0);
  assert.equal(setView(c, catalog.poses[3].views[0], "mobile"), false);
  assert.equal(c.view, first.views[1].id);
  const p = copy(first);
  p.views[0].formats = ["portrait"];
  assert.equal(preferred(p, "mobile")?.id, p.views[1].id);
  setView(c, v, "portrait");
  crop(v, c, 3);
  assert.ok(resolve(catalog, c));
  assert.ok(layout(v,c).corners[0][1] > 0);
});
test("NS-095 only migrate matching pose revisions", () => {
  const stable = {...choose(catalog, first), version: 3};
  const revised = {...choose(catalog, catalog.poses[9]), version: 3, revision: 1};
  assert.ok(upgrade(catalog, stable));
  assert.equal(upgrade(catalog, revised), false);
  const d = blank(1);
  assign(d, d.scenes[0].id, stable);
  assert.ok(validDraft(d));
  d.scenes[0].choice!.top = -1;
  assert.equal(validDraft(d), false);
});
test("NS-099 projection and mirror preserve proportions, crop and version checks", () => {
  const c = choose(catalog, first, "mobile");
  const v = first.views[0];
  const aligned = layout(v, c);
  assert.ok(Math.abs(aligned.corners[0][1] - 0.25) < 0.001);
  const mirrored = layout(v, { ...c, mirror: true });
  assert.ok(
    Math.abs(mirrored.point(0.2, 0.3)[0] + aligned.point(0.2, 0.3)[0] - 1) <
      0.00001,
  );
  assert.ok(warnings(v, { ...c, x: 0.5 }, true));
  for (const invalid of [
    { version: 0 },
    { view: "missing" },
    { zoom: NaN },
    { x: 1 },
    { revision: 555 },
  ])
    assert.equal(resolve(catalog, { ...c, ...invalid }), undefined);
  assert.equal(
    resolve(catalog, choose(catalog, catalog.poses[3], "mobile")),
    undefined,
  );
  assert.equal(
    resolve(catalog, { ...choose(catalog, catalog.poses[6]), mirror: true }),
    undefined,
  );
});
