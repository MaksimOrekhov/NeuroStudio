import test from "node:test";
import assert from "node:assert/strict";
import { newChoice, frameKey, type DesktopDraft } from "../src/desktopEdition.ts";
import { checkDraft } from "../server/desktopEdition.ts";
import { metadataIssues } from "../src/metadataIssues.ts";
import {
  suggest,
  label,
  locked,
  setLock,
  applyVision,
  markManual,
  replaceable,
  fieldsFor,
} from "../web/src/desktopSuggestions.ts";
import { localSuggestions } from "../server/releaseSuggestions.ts";
import { pixels } from "../server/releasePixels.ts";
import sharp from "sharp";

const create = () => {
  const a = newChoice("bay", 1),
    b = newChoice("bay", 2);
  const d: DesktopDraft = {
    id: "a".repeat(36),
    revision: 1,
    works: [a, b],
    title: "",
    description: "",
    cover: "",
  };
  suggest(
    d,
    { title: "The Coast", description: "Tidal pools at sunset.", cover: frameKey(b) },
    "a/b",
    true,
    "Nature",
  );
  suggest(
    a,
    {
      title: "The Bay",
      alt: "A rocky bay.",
      focus: { x: 0.4, y: 0.3 },
      protectedAreas: [{ x: 0, y: 0, width: 0.1, height: 0.1 }],
      palette: ["#112233"],
    },
    "a",
    true,
    "A tag",
  );
  return { a, b, d };
};
test("fill-empty does not erase field sources, focus or theme notes across persistence", () => {
  const { a, d } = create();
  suggest(a, { title: "Local", alt: "Local", palette: ["#334455"] }, "a", false, "", true);
  suggest(d, { title: "Local", description: "Color", cover: "bay:1" }, "a/b", false, "", true);
  d.works.reverse();
  const copy: DesktopDraft = JSON.parse(JSON.stringify(d));
  checkDraft(copy);
  for (const key of fieldsFor(copy)) assert.equal(label(copy, key), "Vision");
  for (const key of fieldsFor(a))
    assert.equal(label(copy.works[1], key), key === "palette" ? "Локально" : "Vision");
  assert.equal(copy.cover, "bay:2");
  assert.equal(copy.suggestions?.note, "Nature");
  assert.equal(copy.works[1].suggestions?.note, "A tag");
});
test("individual Vision acceptance and subsequent manual edit are independent of siblings", () => {
  const { a, d } = create();
  for (const [target, key] of [
    [a, "alt"],
    [a, "title"],
    [d, "title"],
    [d, "description"],
  ] as const) {
    applyVision(target, key, "New words");
    assert.equal(label(target, key), "Vision · закреплено");
    Reflect.set(target, key, "Edited");
    markManual(target, key);
    assert.equal(label(target, key), "Вручную");
    suggest(target, { [key]: "Other" }, target.suggestions!.key, true);
    assert.equal(Reflect.get(target, key), "Edited");
  }
  assert.equal(label(d, "cover"), "Vision");
  assert.deepEqual(a.focus, { x: 0.4, y: 0.3 });
});
test("locks prevent bulk updates, can be removed separately and stale manual copy survives version changes", () => {
  const { a, d } = create();
  for (const t of [d, ...d.works]) {
    setLock(t, true);
    assert.ok(fieldsFor(t).every((name) => !replaceable(t, name)));
  }
  suggest(a, { title: "Not applied" }, "a", true);
  assert.equal(a.title, "The Bay");
  setLock(a, false, "title");
  assert.ok(!locked(a, "title") && locked(a, "alt"));
  suggest(a, { title: "Beach" }, "a", true);
  assert.equal(a.title, "Beach");
  a.alt = "Manual";
  markManual(a, "alt");
  for (const key of ["original", "gentle", "balanced"]) {
    suggest(a, { title: "Palette", alt: "Other" }, key, false);
    assert.match(label(a, "alt"), /Вручную · проверить/);
    assert.equal(a.alt, "Manual");
    assert.match(label(a, "focus"), /закреплено · проверить/);
  }
  setLock(a, false);
  assert.equal(locked(a, "focus"), false);
});
test("ambiguous legacy values retain unknown origin and corrupt provenance fails validation", () => {
  const { a, d } = create();
  a.suggestions = { values: { title: JSON.stringify(a.title) }, vision: true, key: "a" };
  assert.equal(label(a, "title"), "Источник неизвестен");
  suggest(a, { title: "Replacement" }, "a", true);
  assert.equal(a.title, "The Bay");
  checkDraft(d);
  assert.throws(() =>
    checkDraft({ ...d, suggestions: { key: "", values: {}, fields: { unknown: { source: "vision" } } } }),
  );
});
test("weak metadata is flagged and identical local evidence never produces numbered clones", async () => {
  const issues = metadataIssues("Untitled", "A study in blue.", [
    { title: "Silver and Azure", alt: "Blue" },
    { title: "Silver and Azure 2", alt: "Blue" },
  ]);
  assert.ok(issues.length >= 4);
  const one = await pixels(
    await sharp({ create: { width: 80, height: 80, channels: 3, background: "#efbbcc" } })
      .png()
      .toBuffer(),
    "sha",
  );
  const items = localSuggestions([one, one, one], "scenery").works;
  assert.equal(items.filter((w) => w.alt).length, 1);
  assert.ok(items.every((w) => !/[0-9]$/.test(w.title)));
});
