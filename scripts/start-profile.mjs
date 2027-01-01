import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:net";

const profile = process.argv[2];
if (!["stable", "preview", "research"].includes(profile)) {
  throw new Error("Выберите stable, preview или research.");
}

const env = { ...process.env };
for (const key of ["QUALITY", "POSE_CONTROL", "POSE_CATALOG", "PREMIUM", "WALLPAPERS",
  "LOCAL_QUALITY", "SEMANTIC_QC", "RECOVERY", "RESEARCH", "QUALITY_STATS",
  "POSE_REUSE", "POSE_NEGATIVE"]) {
  env["NEUROSTUDIO_" + key] = "0";
}
if (profile !== "stable") Object.assign(env, {
  NEUROSTUDIO_POSE_CONTROL: "1",
  NEUROSTUDIO_POSE_CATALOG: "6",
  NEUROSTUDIO_PREMIUM: "1",
  NEUROSTUDIO_WALLPAPERS: "1",
  NEUROSTUDIO_LOCAL_QUALITY: "1",
  NEUROSTUDIO_QUALITY_STATS: "1",
});
if (profile === "research") Object.assign(env, {
  NEUROSTUDIO_RESEARCH: "1",
  NEUROSTUDIO_POSE_REUSE: "1",
  NEUROSTUDIO_RECOVERY: "1",
  NEUROSTUDIO_SEMANTIC_QC: "1",
});

const port = Number(env.PORT ?? 8787);
if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error("Недопустимый PORT.");
const probe = createServer();
await new Promise((resolve, reject) => {
  probe.once("error", err => reject(new Error(`Порт ${port} недоступен. Проверьте другой запущенный NeuroStudio.`,{cause:err})));
  probe.listen(port,"127.0.0.1",()=>probe.close(resolve));
});

console.log(`NeuroStudio · ${profile} · http://127.0.0.1:${port}`);
for (const [name,value] of Object.entries(env).filter(([name])=>name.startsWith("NEUROSTUDIO_")&&!name.startsWith("NEUROSTUDIO_QC_"))) {
  console.log(`${name}=${value}`);
}
if (env.NEUROSTUDIO_SEMANTIC_QC === "1" &&
    ![env.NEUROSTUDIO_QC_PYTHON,env.NEUROSTUDIO_QC_YUNET].every(path=>path&&existsSync(path))) {
  console.warn("Проверка лиц потребует путей NEUROSTUDIO_QC_PYTHON и NEUROSTUDIO_QC_YUNET. До настройки статус проверки лиц неизвестен.");
}

const child = spawn(process.execPath,[process.env.npm_execpath,"run","start"],{env,stdio:"inherit"});
child.once("error",err=>{ console.error(err.message); process.exitCode=1; });
child.once("exit",(code,signal)=>{ process.exitCode=code??(signal==="SIGINT"?130:1); });
