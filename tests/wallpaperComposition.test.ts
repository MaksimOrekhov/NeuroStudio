import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { choose, validate, type Catalog } from "../web/src/poses/core.ts";
import { fitWallpaper, measureWallpaper, maskCoverage, screenZones, type Screen } from "../web/src/poses/wallpaper.ts";

const pack: Catalog = validate(JSON.parse(readFileSync("web/public/poses/refined.json", "utf8")));

function assertFits(profile: "mobile" | "desktop", screen: Screen) {
  let count = 0;
  for (const p of pack.poses) for (const view of p.views) {
    if (!view.formats.includes(profile)) continue;
    for (const mirror of view.mirror ? [false, true] : [false]) {
      const current = { ...choose(pack, p, profile, view), mirror, zoom: 2, x: .32, y: .16 };
      const choice = fitWallpaper(view, Object.freeze(current), screen);
      const { box } = measureWallpaper(view, choice, screen);
      const { safe } = screenZones(choice, screen);
      const id = [p.id, view.id, profile, JSON.stringify(screen)].join(" ");
      assert.ok(choice.zoom >= .4 && choice.zoom <= 1.03, id);
      assert.ok(box.left >= safe.left - 1e-8 && box.right <= safe.right + 1e-8, id);
      assert.ok(box.top >= safe.top - 1e-8 && box.bottom <= safe.bottom + 1e-8, id);
      assert.deepEqual(fitWallpaper(view, choice, screen), choice, id);
      assert.equal(choice.view, view.id);
      assert.equal(choice.top, current.top);
    }
    count++;
  }
  assert.equal(count, profile === "desktop" ? 120 : 98);
}

test("v6 Mobile fits the visible crop below clock and widgets in each phone preview", () => {
  for (const ratio of [16, 19.5, 20] as const)
    for (const clock of ["none", "left", "center", "large"] as const)
      assertFits("mobile", { ratio, clock, widgets: clock === "large", extraBottom: .05 });
});

test("v6 Desktop reserves the selected side for icons and leaves room below shoes", () => {
  for (const icons of ["auto", "left", "right"] as const)
    for (const bottom of [.05, .06, .07, .08]) for (const side of [.03, .04, .05])
      assertFits("desktop", { icons, bottom, side, extraBottom: .05 });
});

test("diagnostics follow explicit icon side, even after moving the subject", () => {
  const pose = pack.poses[0], v = pose.views[0];
  const choice = { ...choose(pack, pose, "desktop", v), x: .35 };
  assert.match(measureWallpaper(v, choice, { icons: "right" }).warnings.join(), /значков/);
  assert.doesNotMatch(measureWallpaper(v, choice, { icons: "left" }).warnings.join(), /значков/);
  assert.match(measureWallpaper(v, { ...choice, y: .12 }, { dock: true }).warnings.join(), /Dock/);
});

test("manual constraints survive a failed fit and X is unaffected", () => {
  const pose = pack.poses[0], v = pose.views[0];
  const choice = { ...choose(pack, pose, "mobile", v), x: .7, zoom: 2.7, y: -.3, top: .35 };
  const result = fitWallpaper(v, choice, { pinned: { x: true, zoom: true, y: true } });
  assert.deepEqual(result, choice);
  assert.match(measureWallpaper(v, result).warnings.join(), /обрезан/);
  const pinned = fitWallpaper(v, choice, { pinned: { x: true } });
  assert.equal(pinned.x, choice.x);
  assert.notEqual(pinned.zoom, choice.zoom);
  const original = choose(pack, pose, "portrait", v);
  assert.deepEqual(fitWallpaper(v, original), original);
});

test("mask coverage ignores transparent pixels, black background and the sides outside the crop", () => {
  const data = new Uint8ClampedArray([255,0,0,255, 0,0,0,255, 255,0,0,0, 0,0,255,255, 0,0,255,255]);
  assert.equal(maskCoverage(data, 5, 1, 0), .6);
  assert.equal(maskCoverage(data, 5, 1, .2), 1 / 3);
});
