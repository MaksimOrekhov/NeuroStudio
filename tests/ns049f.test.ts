import { session, requestTime, observeQueue, lastResult } from "../web/src/pilot.ts";
import type { Progress } from "../src/publication.ts";
import { DatabaseSync } from "node:sqlite";
import { Queue, enqueue, initQueue, jobs, hash } from "../server/publication.ts";
import type { ReleaseDraft } from "../src/releaseDraft.ts";
import { repository } from "../server/publishing.ts";
import { GitHub } from "../server/releaseRemote.ts";
import { Closed } from "../server/publicationGuard.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { measure, recordEdit, switchPhase, totals, type Phase } from "../src/pilot.ts";
import { crop } from "../src/releaseMetadata.ts";
test("pilot separates human review, setup, waits and pauses", () => {
  const m = measure(500);
  assert.equal(m.automated, false);
  const step = (next: Phase, at: number) => switchPhase(m, next, at);
  step("setup", 1500);
  step("vision", 7500);
  step("metadata", 11500);
  step("pause", 13500);
  step("preview", 33500);
  step("github", 34500);
  step("delivery", 36500);
  step("ci", 37500);
  step("pause", 39500);
  assert.deepEqual(totals(m), { activeMs: 4000, waitMs: 7000, totalMs: 39000 });
  assert.equal(m.ms.pause, 20000);
  assert.equal(m.ms.setup, 6000);
});
test("automated pilot cannot contribute a human result or negative time", () => {
  const m = measure(100, true);
  switchPhase(m, "files", 200);
  switchPhase(m, "pause", 50);
  assert.equal(m.automated, true);
  assert.equal(totals(m).totalMs, 100);
  assert.equal(totals(m).waitMs, 0);
});
test("pilot counts distinct corrected fields and individual crop commits without values", () => {
  const m = measure(0);
  for (const field of ["title", "title", "alt", "portrait", "landscape", "landscape"])
    recordEdit(m, "metadata", { field, target: 2, operation: "set", value: "private text" });
  recordEdit(m, "metadata", { field: "theme", operation: "accept", target: 0 });
  recordEdit(m, "accept", { target: 0 });
  assert.deepEqual(m.fields, ["2.title", "2.alt"]);
  assert.equal(m.crops, 3);
  assert.equal(m.commands, 8);
  assert.ok(!JSON.stringify(m).includes("private text"));
});
test("pilot 9:19.5 crop at 1x respects native resolution and bounds", () => {
  for (const [width, height, expected] of [
    [1440, 2560, 1182],
    [1440, 2176, 1004],
  ]) {
    for (const x of [0, 0.5, 1]) {
      const frame = crop(width, height, 9 / 19.5, [x, 0.28], true);
      assert.equal(frame.width, expected);
      assert.equal(frame.height, height);
      assert.equal(frame.y, 0);
      assert.ok(frame.x >= 0 && frame.width + frame.x <= width);
    }
  }
});
for (const stage of ["preparing", "creating", "checking", "waiting", "deploying", "live"] as const) {
  test("pilot cancellation boundary: " + stage, async () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE drafts(id TEXT,body TEXT,revision INTEGER,checksum TEXT)");
    initQueue(db);
    const d = {
      draftId: "d",
      revision: 2,
      approval: {
        mode: "manual",
        repository,
        base: "a".repeat(40),
        reviewId: "review",
        content: "fingerprint",
        revision: 1,
        at: "now",
        rights: true,
        publicOnly: true,
        assignmentHash: hash("a"),
      },
    } as ReleaseDraft;
    enqueue(db, d, "a", "Test");
    const j = jobs(db)[0];
    j.stage = stage;
    j.exposed = stage !== "preparing";
    if (j.exposed) {
      j.pushed = true;
      j.proof = {sha:"c".repeat(40)} as NonNullable<typeof j.proof>;
    }
    if (stage !== "preparing" && stage !== "creating") j.pr = 12;
    if (stage === "deploying" || stage === "live") j.merged = "b".repeat(40);
    const body = JSON.stringify(j);
    db.prepare("UPDATE publications SET body=?,checksum=?").run(body, hash(body));
    let inspections = 0;
    const q = new Queue(db, () => d, "", "", undefined, new class extends GitHub {
      override async inspect() {
        inspections++;
        if (stage === "creating") return {head:j.proof!.sha};
        throw new Closed("PR закрыт без слияния.");
      }
    }());
    try {
      if (j.merged) {
        assert.throws(() => q.command(j.id, "cancel"));
        assert.equal(jobs(db)[0].stage, stage);
      } else {
        await q.command(j.id, "cancel");
        assert.equal(inspections, j.exposed ? 1 : 0);
        assert.equal(d.approval, null);
        const after = q.list()[0];
        assert.equal(after.stage, "cancelled");
        assert.equal(after.pr, j.pr);
        if (j.exposed) assert.match(after.message!, /публичными/);
        assert.throws(() => q.command(j.id, "retry"));
      }
    } finally {
      await q.close();
      db.close();
    }
  });
}
test("pilot binds only the submitted draft, separates background stages and never stores its id", () => {
  session.value = measure(performance.now(), true);
  const job: Progress = {
    draftId: "private-id",
    id: "private-operation",
    title: "private-title",
    mode: "manual",
    stage: "checking",
  };
  requestTime("publish", { draftId: job.draftId })(true, 4321, job.id);
  observeQueue([{ ...job, draftId: "another" }]);
  assert.equal(session.value.phase, "files");
  observeQueue([job]);
  assert.equal(session.value.phase, "ci");
  observeQueue([{ ...job, stage: "waiting" }]);
  assert.equal(session.value.phase, "pause");
  observeQueue([{ ...job, stage: "deploying" }]);
  assert.equal(session.value.phase, "delivery");
  observeQueue([{ ...job, stage: "live" }]);
  assert.equal(session.value, undefined);
  assert.equal(JSON.parse(lastResult.value).bytes, 4321);
  assert.ok(!lastResult.value.includes("private-"));
});
test("failed requests return to review without counting unsaved edits", () => {
  session.value = measure(performance.now(), true);
  switchPhase(session.value, "metadata", performance.now());
  requestTime("metadata", { target: 1, field: "title", operation: "set" })(false);
  assert.equal(session.value.phase, "metadata");
  assert.equal(session.value.commands, 0);
  assert.equal(session.value.fields.length, 0);
  session.value = undefined;
});
