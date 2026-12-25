import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { Queue, initQueue, jobs, hash, type Job } from "../server/publication.ts";
import { GitHub } from "../server/releaseRemote.ts";
import { Failure } from "../server/publishing.ts";

const base = "1".repeat(40),
  head = "2".repeat(40);
function setup(stage = "checking", attempts = 0) {
  const db = new DatabaseSync(":memory:");
  initQueue(db);
  // Serialized v1 job. No network counter or elapsed-time fields.
  const body = JSON.stringify({
    id: "one",
    draftId: "d",
    stage,
    branch: "release/one",
    mode: "manual",
    approval: { base, revision: 1 },
    pr: 1,
    proof: { sha: head },
    attempts,
    due: 0,
    merged: stage === "deploying" ? head : undefined,
  });
  db.prepare("INSERT INTO publications VALUES(?,?,?,?,?)").run("one", "d", 1, body, hash(body));
  let offline = false,
    now = 100000;
  const g = new (class extends GitHub {
    override async inspect() {
      if (offline) throw new Failure("github");
      return { head, pr: 1, clean: true };
    }
    override async permissions() {}
    override async ci() {
      return stage === "waiting" ? "Проверки пройдены" : "Ожидаем verify";
    }
    override async live() {
      if (offline) throw new Failure("github");
      return { message: "Pages" };
    }
  })();
  const queue = () =>
    new Queue(
      db,
      () => {
        throw Error();
      },
      "",
      "",
      undefined,
      g,
    );
  const read = () => jobs(db)[0];
  async function poll(error = false, early = false) {
    offline = error;
    now = Math.max(now, read().due - (early ? 1 : 0));
    const q = queue();
    await q.tick(now);
    await q.close();
    return read();
  }
  return { db, poll, read, queue };
}
test("P1 GitHub cannot pin base when main changes during merge", async () => {
  let writes = 0,
    current = base;
  const g = new (class extends GitHub {
    override async api(_: AbortSignal, path: string) {
      if (path.endsWith("/merge")) {
        current = head;
        writes++;
        return { merged: true, sha: head };
      }
      return { sha: current, protected: false };
    }
  })();
  const j = { mode: "auto", approval: { mode: "auto", base }, pr: 1, proof: { sha: head } } as Job;
  await g.merge(j, new AbortController().signal);
  assert.equal(writes, 0);
});
for (const n of [5, 10, 20])
  test("P2 one transient failure after " + n + " regular polls", async () => {
    const x = setup();
    try {
      for (let i = 0; i < n; i++) await x.poll();
      assert.equal((await x.poll(true)).stage, "checking");
    } finally {
      x.db.close();
    }
  });
for (const stage of ["checking", "deploying", "waiting"]) {
  test("P2 bounded alternating polls and backoff: " + stage, async () => {
    const x = setup(stage);
    try {
      const limit = stage === "waiting" ? 120 : 24;
      for (let n = 1; n <= limit; n++) {
        const before = x.read().due;
        const e = await x.poll(true);
        assert.equal(e.stage, stage);
        assert.equal(e.failures, 1);
        assert.equal(e.polls, n - 1);
        assert.equal(e.due, Math.max(100000, before) + 6000);
        assert.deepEqual(await x.poll(false, true), e);
        const ok = await x.poll();
        assert.equal(ok.failures, 0);
        assert.equal(ok.polls, n);
        assert.equal(ok.stage, n === limit ? "failed" : stage);
        if (n !== limit)
          assert.equal(ok.due, e.due + Math.min(stage === "waiting" ? 300000 : 60000, 3000 * 2 ** n));
      }
      assert.match(x.read().message!, /ожидания/);
    } finally {
      x.db.close();
    }
  });
}
test("P2 restore v1, reset failures on success, exhaust six, retry without new PR", async () => {
  const x = setup("checking", 10);
  try {
    assert.equal(x.read().polls, 10);
    assert.equal(x.read().failures, 0);
    await x.poll(true);
    assert.equal((await x.poll(true)).failures, 2);
    const ok = await x.poll();
    assert.equal(ok.failures, 0);
    assert.equal(ok.polls, 11);
    for (let n = 1; n <= 6; n++) {
      const before = x.read();
      const next = await x.poll(true);
      assert.equal(next.failures, n);
      assert.equal(next.stage, n === 6 ? "failed" : "checking");
      assert.equal(next.due - before.due, n === 6 ? 0 : Math.min(60000, 3000 * 2 ** n));
    }
    const q = x.queue();
    q.command("one", "retry");
    await q.close();
    assert.equal(x.read().failures, 0);
    assert.equal(x.read().polls, 0);
    assert.equal(x.read().cycles, 0);
    assert.equal(x.read().due, 0);
    const resumed = await x.poll();
    assert.equal(resumed.pr, 1);
    assert.equal(resumed.proof?.sha, head);
    assert.equal(resumed.stage, "checking");
  } finally {
    x.db.close();
  }
});
for (const rule of ["unprotected", "strict", "loose", "admin bypass", "unknown"]) {
  test("P1 refuses GitHub write even with " + rule, async () => {
    let writes = 0;
    const g = new (class extends GitHub {
      override async api(_: AbortSignal, path: string, filter?: string, body?: object) {
        if (body) writes++;
        if (!path) return filter === ".permissions.push" ? true : { admin: rule === "admin bypass" };
        if (path === "/branches/main")
          return { sha: base, protected: rule === "unknown" ? undefined : rule !== "unprotected" };
        if (rule === "unknown") throw new Failure("rights");
        return { strict: rule === "strict" };
      }
    })();
    const j = { mode: "auto", approval: { mode: "auto", base }, pr: 1, proof: { sha: head } } as Job;
    const signal = new AbortController().signal;
    await g.permissions(j, signal);
    assert.equal(await g.merge(j, signal), undefined);
    assert.equal(writes, 0);
  });
}
test("P2 global ceiling bounds changing CI states", async () => {
  const x = setup();
  try {
    const body = JSON.stringify({ ...x.read(), cycles: 719 });
    x.db.prepare("UPDATE publications SET body=?,checksum=?").run(body, hash(body));
    const next = await x.poll(true);
    assert.equal(next.stage, "failed");
    assert.match(next.message!, /ожидания/);
  } finally {
    x.db.close();
  }
});
