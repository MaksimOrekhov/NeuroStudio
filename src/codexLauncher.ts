import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { delimiter, dirname, join } from "node:path";
import { promisify } from "node:util";

export interface Launcher {
  command: string;
  args: string[];
}

const exec = promisify(execFile);
const probe = { windowsHide: true, timeout: 5000 };

// Desktop's resources directory is normally absent from a standalone npm start PATH.
// Query the current user's registered installation, never a hard-coded package version.
async function desktopCli(): Promise<string | undefined> {
  const shell = join(process.env.SystemRoot!, "System32/WindowsPowerShell/v1.0/powershell.exe");
  const { stdout } = await exec(shell, ["-NoProfile", "-NonInteractive", "-Command",
    "[Console]::OutputEncoding = [Text.Encoding]::UTF8; (Get-AppxPackage -Name OpenAI.Codex).InstallLocation"], probe);
  const root = stdout.trim();
  const file = join(root, "app/resources/codex.exe");
  return root && existsSync(file) ? file : undefined;
}

export function newerCli(candidate: string, current: string): boolean {
  const stable = /^\d+\.\d+\.\d+$/;
  if (!stable.test(candidate) || !stable.test(current)) return false;
  const parts = current.split(".").map(Number);
  for (const [i, n] of candidate.split(".").map(Number).entries()) {
    if (n !== parts[i]) return n > parts[i];
  }
  return false;
}

async function discover(): Promise<Launcher> {
  const entry = (process.env.PATH ?? "").split(delimiter).filter(Boolean)
    .map((dir) => join(dir, "node_modules/@openai/codex/bin/codex.js")).find(existsSync);
  // On Windows the npm shim is a .cmd file. Launch its JS entry directly, without a shell.
  const fallback = entry ? { command: process.execPath, args: [entry] } : { command: "codex", args: [] };
  if (process.platform !== "win32") return fallback;
  try {
    const desktop = await desktopCli();
    if (!desktop) return fallback;
    const { stdout } = await exec(desktop, ["--version"], probe);
    const version = /^codex-cli (\S+)/.exec(stdout.trim())?.[1];
    if (!version) return fallback;
    if (entry) {
      const npm = JSON.parse(await readFile(join(dirname(entry), "../package.json"), "utf8"));
      if (!newerCli(version, npm.version)) return fallback;
    }
    return { command: desktop, args: [] };
  } catch {
    return fallback; // Desktop discovery is optional, including on locked-down Windows hosts.
  }
}

let detected: Promise<Launcher> | undefined;
export async function resolveCodex(): Promise<Launcher> {
  if (process.env.CODEX_BIN) return { command: process.env.CODEX_BIN, args: [] };
  return detected ??= discover();
}

/** Local executable check only. No account access or planning request. */
export async function codexAvailable(): Promise<boolean> {
  try {
    const { command, args } = await resolveCodex();
    await exec(command, [...args, "--version"], probe);
    return true;
  } catch {
    detected = undefined; // retry discovery after a Desktop update
    return false;
  }
}
