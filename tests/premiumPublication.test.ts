import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { checkDesktop, premiumDiscovery, publishDiscovery, response } from "../server/desktopProtocol.ts";
import { enqueueDesktop, initQueue, jobs, Queue } from "../server/publication.ts";
import type { DesktopBridge, DesktopReceipt } from "../server/desktopBridge.ts";
import type { GitHub } from "../server/releaseRemote.ts";

test("Premium publication requires matching protocol, method and activation", t => {

  const old = process.env.NEUROSTUDIO_PREMIUM_PUBLISH;
  t.after(() => { if (old === undefined) delete process.env.NEUROSTUDIO_PREMIUM_PUBLISH;
    else process.env.NEUROSTUDIO_PREMIUM_PUBLISH = old; });
  delete process.env.NEUROSTUDIO_PREMIUM_PUBLISH;
  assert.throws(() => checkDesktop(publishDiscovery, 2));
  process.env.NEUROSTUDIO_PREMIUM_PUBLISH = "1";
  assert.deepEqual(checkDesktop(publishDiscovery, 2), publishDiscovery);
  for (const change of [{mode:undefined},{dryRun:true},{publication:"other"},{capability:"other"}]) {
    const data = {...publishDiscovery,...change};
    assert.throws(() => response(JSON.stringify({version:1,ok:true,data}),2));
  }
  for (const change of [premiumDiscovery,{provenance:"other"},{operations:premiumDiscovery.operations}])
    assert.throws(() => checkDesktop({...publishDiscovery,...change},2));
});

test("interrupted activation cannot be replayed by a restarted queue", async t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  initQueue(db);
  const receipt = {draft:{id:"draft",revision:1,title:"Night"},result:{base:"main",reviewId:"review"}} as DesktopReceipt;
  enqueueDesktop(db,receipt);
  assert.throws(() => enqueueDesktop(db,receipt));
  let attempts = 0;
  const bridge = {activate: async (...args: Parameters<DesktopBridge["activate"]>) => {
    args[4]!();
    attempts++;
    throw Error("interrupted");
  }} as unknown as DesktopBridge;
  const remote = {inspect:async()=>({}), permissions:async()=>{}} as unknown as GitHub;
  const restart = () => new Queue(db,()=>{throw Error()},".","",undefined,remote,bridge);
  await restart().tick();
  assert.equal(jobs(db)[0].activationStarted,"review");
  await restart().tick(Number.MAX_SAFE_INTEGER);
  assert.equal(attempts,1);
});
