import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile, access } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import Fastify from "fastify";
import { capabilities, Failure, inspect, publishing } from "../server/publishing.ts";

const sha = "a".repeat(40);
const data = {
  themes:["Future"], lighting:["Moon"], hair:["Red"], colors:{ Red:"#ff0000" },
  limits:{ master:40, download:30, output:20, edge:10 }, roles:["thumb","preview","download","card"],
  operations:["capabilities","status","prepare","review","validate","activate","future"],
  ratios:[12,19.5], format:"NS-007", maxSceneBytes:100, withdraw:false,
  focus:"normalized", text:"English", slug:"^[a-z]+$", asset:"./releases/{release}/{work}-{role}.webp",
};
const success = JSON.stringify({ version:1, ok:true, data:{ ...data, token:"hidden" } });
const code = (expected:string) => (e:unknown) => e instanceof Failure && e.code === expected;

const response = (patch:object) => JSON.stringify({ version:1, ok:true, data:{...data,...patch} });
for (const op of data.operations.slice(0,6)) {
  test("requires operation " + op, () => {
    assert.throws(() => capabilities(response({ operations:data.operations.filter(v => v !== op) })),code("cli"));
  });
}

test("rejects malformed, empty and missing v1 fields", () => {
  for (const key of Object.keys(data)) {
    for (const value of [undefined,null,{},[], "", "  "]) {
      assert.throws(() => capabilities(response({[key]:value})),code("cli"),key);
    }
  }
  for (const key of ["themes","hair","lighting","roles","operations"] as const) {
    for (const value of [1,false," ","duplicate"]) {
      assert.throws(() => capabilities(response({[key]:[...data[key],"duplicate",value]})),code("cli"));
    }
  }
  for (const patch of [
    {colors:{" ":"#abcdef"}},{colors:{Gold:"#xyz"}},{colors:{Gold:123}},
    {format:"unknown"},{roles:["preview","download"]},{ratios:["19"]},{ratios:[-1]},{ratios:[0]},
    {withdraw:1},{focus:5},{text:true},{asset:42},{slug:false},
  ]) assert.throws(() => capabilities(response(patch)),code("cli"));
  for (const n of [undefined,0,-1,1.5,"10",Number.MAX_SAFE_INTEGER+1]) {
    assert.throws(() => capabilities(response({maxSceneBytes:n})),code("cli"));
    for (const key of Object.keys(data.limits))
      assert.throws(() => capabilities(response({limits:{...data.limits,[key]:n}})),code("cli"));
  }
  for (const ok of [false,"true",1]) assert.throws(() => capabilities(JSON.stringify({version:1,ok,data})),code("cli"));
  assert.throws(() => capabilities(JSON.stringify({version:1,ok:true,data,error:{code:"FAILED"}})),code("cli"));
  for (const role of ["thumb","preview","download"])
    assert.throws(() => capabilities(response({roles:data.roles.filter(r => r !== role)})),code("cli"));
});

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
  let failInstall = true;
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
    if (args.includes("ci")) {
      assert.ok(args.includes("--ignore-scripts"));
      assert.equal(cwd,join(root,"checkout","app"));
      if (failInstall) throw new Failure("deps");
    }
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
  await assert.rejects(check(),code("deps"));
  failInstall = false;
  assert.equal((await check()).sha,sha);
  assert.equal(calls.filter(c => c.includes(" ci ")).length,2);
  await assert.rejects(access(join(path,"app/node_modules")));
  assert.ok(calls.some(c => c.includes("worktree add --detach")));
  assert.ok(!calls.some(c => /(^| )(push|commit|checkout -b|switch|activate|pr create) /.test(c)));
});

test("clean clone without node_modules, isolated npm failure, cleanup and retry", async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(),"NS 049 Чистый ")));
  t.after(() => rm(root,{recursive:true,force:true}));
  const path = join(root,"сайт");
  await mkdir(join(path,".git"),{recursive:true});
  await mkdir(join(path,"app/scripts"),{recursive:true});
  await writeFile(join(path,"app/scripts/studio.mjs"),"current");
  let installs = 0;
  const run: Parameters<typeof inspect>[2] = async (_,args,cwd,stage,input) => {
    if (args.includes("--is-inside-work-tree") || args.includes(".permissions.push")) return "true";
    if (args.includes("--is-shallow-repository")) return "false";
    if (args.includes("config")) return "https://github.com/MaksimOrekhov/neuro-dreams-verse.git";
    if (args.includes("show")) return "current";
    if (args.includes("ci")) {
      assert.equal(cwd,join(root,"checkout","app"));
      await mkdir(join(cwd,"node_modules"),{recursive:true});
      if (++installs === 2) throw new Failure(stage);
    }
    if (input && installs === 4) return response({operations:["capabilities"]});
    return input ? success : sha;
  };
  const app = Fastify();
  t.after(() => app.close());
  publishing(app,root,[path],(p,r) => inspect(p,r,run,"22.22.0"));
  for (const expected of [sha,"deps",sha,"cli",sha]) {
    const {last} = (await app.inject({method:"POST",url:"/api/publishing/check",
      headers:{host:"localhost",origin:"http://localhost"},payload:{path}})).json();
    assert.equal(last.code ?? last.sha,expected);
    if (last.code) assert.equal(last.data,undefined);
    for (const name of ["checkout","private","active","сайт/app/node_modules"])
      await assert.rejects(access(join(root,name)),{code:"ENOENT"});
  }
  assert.equal(installs,5);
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
  await writeFile(join(root,"settings.json"),JSON.stringify({
    path,last:{...saved.last,data:{...data,operations:["capabilities"]}},
  }));
  const cached = (await next.inject("/api/publishing")).json().last;
  assert.equal(cached.code,"cli");
  assert.equal(cached.data,undefined);
  await next.close();
});
