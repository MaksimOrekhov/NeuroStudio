import test from "node:test";
import assert from "node:assert/strict";
import * as timer from "../web/src/pilot.ts";
import { measure } from "../src/pilot.ts";
import type { Progress } from "../src/publication.ts";

let now = 0;
const job: Progress = {
  id: "operation",
  draftId: "draft",
  stage: "waiting",
  title: "test",
  mode: "manual",
  pr: 42,
};
const url = "https://github.com/MaksimOrekhov/neuro-dreams-verse/pull/42";
class Link {
  constructor(
    public href: string,
    public dataset: { operation: string; draft: string },
  ) {}
  closest(selector: string) {
    return selector.includes("a[") ? this : null;
  }
}
class Click {
  type = "click";
  detail = 1;
  constructor(public target: Link) {}
}
function open(href = url, row = job) {
  timer.interaction(
    new Click(
      new Link(href, { operation: row.id, draft: row.draftId }),
    ) as unknown as Event,
  );
}
test.beforeEach(() => {
  now = 0;
  Object.defineProperty(performance, "now", {
    configurable: true,
    value: () => now,
  });
  Object.assign(globalThis, { Element: Link, MouseEvent: Click });
  timer.session.value = measure(now);
});
test.afterEach(() => timer.finish());
function queue(stage: Progress["stage"] = "waiting") {
  timer.requestTime("publish", { draftId: job.draftId })(true, 0, job.id);
  timer.observeQueue([{ ...job, stage }]);
}
function result() {
  timer.finish();
  return JSON.parse(timer.lastResult.value);
}
test("external PR interval alone never counts as active", () => {
  queue();
  open();
  now = 50000;
  assert.equal(result().activeMs, 0);
});
for (const [name, href, row] of [
  ["other PR", url + "1", job],
  ["other repo", url.replace("neuro-dreams-verse", "NeuroStudio"), job],
  ["other operation", url, { ...job, id: "other" }],
  ["other draft", url, { ...job, draftId: "other" }],
] as const)
  test(name, () => {
    queue();
    open(href, row);
    assert.equal(timer.session.value?.phase, "pause");
  });
test("manual pause survives links, CI and deploy", () => {
  queue();
  timer.phase("pause");
  open();
  timer.observeQueue([{ ...job, stage: "deploying" }]);
  assert.equal(timer.session.value?.phase, "pause");
});
test("quiet review has an idle limit", () => {
  now = 600000;
  const r = result();
  assert.ok(r.activeMs >= 30000 && r.activeMs <= 120000);
});
test("another job for same draft cannot finish measurement", () => {
  queue();
  timer.observeQueue([{ ...job, id: "old", stage: "live" }, job]);
  assert.ok(timer.session.value);
});
test("focused reading, preview in another tab, minimize and return are exclusive", () => {
  now = 40000;
  timer.foreground(false);
  now = 50000;
  timer.foreground(false);
  now = 200000;
  timer.foreground(true);
  now = 210000;
  const r = result();
  assert.equal(r.activeMs, 50000);
  assert.equal(r.ms.pause, 160000);
});
test("manual pause survives returning and pending request", () => {
  const done = timer.requestTime("review", {});
  timer.phase("pause");
  timer.foreground(false);
  now = 50000;
  done(true);
  timer.foreground(true);
  now = 70000;
  assert.equal(result().activeMs, 0);
});
test("confirmed subset of an external interval, CI and deploy never overlap", () => {
  queue("checking");
  open();
  now = 5000;
  timer.observeQueue([job]);
  open();
  timer.foreground(false);
  now = 30000;
  timer.foreground(true);
  now = 31000;
  timer.observeQueue([{ ...job, stage: "deploying" }]);
  timer.foreground(false);
  now = 40000;
  timer.observeQueue([{ ...job, stage: "live" }]);
  timer.foreground(true);
  timer.confirmGithub(26);
  assert.equal(result().githubConfirmedMs, 0);
  timer.confirmGithub(7);
  const r = result();
  assert.equal(r.githubConfirmedMs, 7000);
  assert.equal(r.githubExternalMs, 25000);
  assert.equal(r.waitMs, 14000);
  assert.equal(r.activeMs, 0);
  assert.equal(r.totalMs, 40000);
});
test("failure, retry, cancellation and new session isolate pending callbacks", () => {
  queue("failed");
  now = 1000;
  timer.observeQueue([{ ...job, stage: "checking" }]);
  now = 2000;
  timer.observeQueue([{ ...job, stage: "cancelled" }]);
  assert.equal(timer.session.value, undefined);
  assert.equal(result().waitMs, 1000);
  timer.session.value = measure(now);
  const late = timer.requestTime("publish", { draftId: "d" });
  timer.finish();
  timer.session.value = measure(now);
  late(true, 0, job.id);
  timer.observeQueue([{ ...job, stage: "live" }]);
  now = 3000;
  assert.equal(result().activeMs, 1000);
});
test("explicit resume restores the latest wait, never active GitHub", () => {
  queue("checking");
  timer.phase("pause");
  now = 1000;
  timer.observeQueue([{ ...job, stage: "deploying" }]);
  now = 3000;
  timer.resume();
  now = 5000;
  const r = result();
  assert.equal(r.ms.delivery, 2000);
  assert.equal(r.activeMs, 0);
  assert.equal(r.ms.pause, 3000);
});
test("CI and deployment ignore even a matching link and manual work selection", () => {
  queue("checking");
  open();
  timer.phase("metadata");
  now = 6000;
  timer.observeQueue([{ ...job, stage: "deploying" }]);
  open();
  now = 8000;
  const r = result();
  assert.equal(r.waitMs, 8000);
  assert.equal(r.githubExternalMs, 0);
});
test("background completion bounds external time and never auto-confirms it", () => {
  queue();
  open();
  timer.foreground(false);
  now = 7000;
  timer.observeQueue([{ ...job, stage: "live" }]);
  now = 50000;
  timer.foreground(true);
  const r = result();
  assert.equal(r.githubExternalMs, 7000);
  assert.equal(r.githubConfirmedMs, 0);
  assert.equal(r.activeMs, 0);
});
test("an unrelated publication cannot change a tracked failure or retry", () => {
  queue("failed");
  timer.observeQueue([
    { ...job, id: "unrelated", draftId: "different", stage: "live" },
    { ...job, stage: "checking" },
  ]);
  now = 4000;
  assert.equal(result().ms.ci, 4000);
});
test("reload boundary saves once and ignores old queue notifications", () => {
  queue();
  open();
  now = 3000;
  timer.finish(); // pagehide
  const saved = timer.lastResult.value;
  now = 9000;
  timer.finish();
  assert.equal(timer.lastResult.value, saved);
  timer.session.value = measure(now);
  timer.observeQueue([{ ...job, stage: "live" }]);
  assert.ok(timer.session.value);
  now = 10000;
  assert.equal(result().activeMs, 1000);
});
test("background PR without focus events stops at next Studio input", () => {
  queue();
  open();
  now = 2000;
  const event = new Click(new Link("", { operation: "", draft: "" }));
  event.type = "pointerdown";
  timer.interaction(event as unknown as Event);
  now = 60000;
  const r = result();
  assert.equal(r.githubExternalMs, 2000);
  assert.equal(r.activeMs, 0);
  assert.equal(r.ms.pause, 58000);
});
