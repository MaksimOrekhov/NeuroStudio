import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile, access } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import Fastify from "fastify";
import { capabilities, Failure, inspect, publishing } from "../server/publishing.ts";

const sha = "a".repeat(40);
const data = { themes:["Future"], lighting:["Moon"], hair:["Red"], colors:{ Red:"#f00" },
  limits:{ edge:1 }, roles:["card"], operations:["capabilities"], ratios:[12], format:"new" };
const success = JSON.stringify({ version:1, ok:true, data:{ ...data, token:"hidden" } });
const code = (expected:string) => (e:unknown) => e instanceof Failure && e.code === expected;

test("capabilities requires v1 and reads dynamic catalog without forwarding extra fields", () => {
  assert.throws(() => capabilities("old CLI"),code("cli"));
  assert.throws(() => capabilities('{"version":2}'),code("protocol"));
  assert.throws(() => capabilities('{"version":1,"ok":true,"data":{}}'),code("cli"));
  assert.deepEqual(JSON.parse(JSON.stringify(capabilities(success))),data);
});

test("checkout gates, offline, auth, permissions and exact read-only operation", async t => {
  const root = await mkdtemp(join(tmpdir(),"Студия 049 "));
  t.after(() => rm(root,{recursive:true,force:true}));
  const path = join(root,"Мой сайт");
  let origin = "https://example.org/repo";
  let denied: "auth" | "github" | undefined;
  let push = false;
  const calls:string[] = [];
  const run: Parameters<typeof inspect>[2] = async (file,args,cwd,_,input) => {
    const command = args.join(" ");
    calls.push(command);
    if (args.includes("--is-inside-work-tree")) return "true";
    if (args.includes("--is-shallow-repository")) return "false";
    if (args.includes("config")) return origin;
    if (args.includes("rev-parse")) return sha;
    if (args.includes("show")) return "current";
    if (file === "gh" && denied) throw new Failure(denied);
    if (args.includes(".permissions.push")) return String(push);
    if (args.includes(".commit.sha")) return sha;
    if (input) {
      assert.deepEqual(JSON.parse(input),{version:1,operation:"capabilities"});
      assert.equal(cwd,join(root,"checkout","app"));
      return success;
    }
    return "";
  };
  const check = (v="22.22.0") => inspect(path,root,run,v);
  await assert.rejects(check(),code("path"));
  await mkdir(path);
  await assert.rejects(check(),code("git"));
  await mkdir(join(path,".git"));
  await assert.rejects(check(),code("origin"));
  origin = "git@github.com:MaksimOrekhov/neuro-dreams-verse.git";
  await assert.rejects(check("22.17.1"),code("node"));
  await assert.rejects(check(),code("cli"));
  await mkdir(join(path,"app/scripts"),{recursive:true});
  await writeFile(join(path,"app/scripts/studio.mjs"),"throw Error()");
  await assert.rejects(check(),code("deps"));
  for (const dep of ["sharp","prettier","yauzl"]) {
    const dir = join(path,"app/node_modules",dep);
    await mkdir(dir,{recursive:true});
    await writeFile(join(dir,"package.json"),"{}");
  }
  await assert.rejects(check(),code("cli"));
  await writeFile(join(path,"app/scripts/studio.mjs"),"current\r\n");
  for (const why of ["auth","github"] as const) {
    denied = why;
    await assert.rejects(check(),code(why));
  }
  denied = undefined;
  await assert.rejects(check(),code("rights"));
  assert.ok(!calls.some(c => c.includes("worktree")));
  push = true;
  assert.equal((await check()).sha,sha);
  assert.ok(calls.some(c => c.includes("worktree add --detach")));
  assert.ok(!calls.some(c => /(^| )(push|commit|checkout -b|switch|activate|pr create) /.test(c)));
});

test("local scope, crash recovery, concurrent lock, retry and persistence across app restart", async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(),"NS 049 Папка ")));
  t.after(() => rm(root,{recursive:true,force:true}));
  const path = join(root,"проект");
  const url = "/api/publishing/check";
  const headers = { host:"localhost:8787",origin:"http://localhost:8787" };
  const request = { method:"POST" as const,url,headers,payload:{path} };
  let release!: () => void;
  let enter!: () => void;
  const waiting = new Promise<void>(r => release = r);
  const started = new Promise<void>(r => enter = r);
  let count = 0;
  function start() {
    const app = Fastify();
    publishing(app,root,["other",path],async () => {
      count++;
      if (count === 1) {
        enter();
        await waiting;
        throw new Failure("github");
      }
      return {sha,data};
    });
    return app;
  }
  const app = start();
  assert.equal((await app.inject({...request,headers:{host:headers.host}})).statusCode,403);
  assert.equal((await app.inject({...request,headers:{...headers,origin:"https://evil.test"}})).statusCode,403);
  for (const payload of [{path:"../unsafe"},{path,operation:"activate"},{path,url:"file:///"}])
    assert.equal((await app.inject({...request,payload})).statusCode,400);
  const tree = join(root,"checkout");
  await mkdir(tree);
  assert.equal((await app.inject(request)).json().code,"workspace");
  await access(tree);
  await writeFile(join(root,"active"),"v1");
  const pending = app.inject(request).then(r => r.json());
  await started;
  await assert.rejects(access(tree));
  assert.equal((await app.inject(request)).json().code,"busy");
  release();
  assert.equal((await pending).last.code,"github");
  const saved = (await app.inject(request)).json();
  assert.equal(saved.last.sha,sha);
  assert.equal(saved.path,path);
  await app.close();
  const next = start();
  assert.deepEqual((await next.inject("/api/publishing")).json(),saved);
  await next.close();
});
