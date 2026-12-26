import { mkdir, readFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { CodexError, runCodex } from "../src/codex.ts";
import { writeAtomic } from "../src/persistence.ts";
import { findingTrack, type TasteAnalysisView, type TasteFinding, type TasteProposal, type TasteVersion } from "../src/tasteAnalysis.ts";
import { cleanHints } from "../src/creativeMemory.ts";
import type { ReleaseDraft } from "../src/releaseDraft.ts";
import { usableFindings } from "./history.ts";
import { planningHistory, type CollectionView, safeImagePath } from "./collections.ts";
import { compareTaste, preferenceCopy, tasteAnalysisSchema, validateTasteResult } from "./tasteAnalysisResult.ts";
import { prepareTasteAnalysis, safeTasteText, sharedAnalysisFields } from "./tasteAnalysisInput.ts";
import { libraryTaste, type TasteObservation } from "./tasteProfile.ts";

const checksum = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const now = () => new Date().toISOString();
const file = (dir: string) => join(dir, ".taste-analysis.json");
const historyLimit = 12;
const maxFindings = 30;

interface State {
  version: 1;
  revision: number;
  lastAttempt?: string;
  attemptedHash?: string;
  retryableFailure?: boolean;
  latest?: { at: string; hash: string; hashes: Record<string, string>; stats: NonNullable<TasteAnalysisView["stats"]> };
  pending?: { hash: string; proposals: TasteProposal[]; fingerprints: Record<string, string> };
  error?: string;
  accepted?: TasteVersion;
  history: TasteVersion[];
  rejected: Record<string, string>;
}

async function load(dir: string): Promise<State> {
  try {
    const stored = JSON.parse(await readFile(file(dir), "utf8")) as State;
    if (stored?.version !== 1 || !Number.isSafeInteger(stored.revision) || !Array.isArray(stored.history)
      || !stored.rejected || (stored.accepted && !Array.isArray(stored.accepted.findings))
      || (stored.pending && !Array.isArray(stored.pending.proposals))) throw new Error("Повреждён файл версий профиля");
    return stored;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, revision: 0, history: [], rejected: {} };
    throw e;
  }
}
async function save(dir: string, state: State) {
  await mkdir(dir, { recursive: true });
  await writeAtomic(file(dir), JSON.stringify({ ...state, revision: state.revision + 1 }, null, 2));
}

type Opinion = { body: string; checksum: string };
async function previousVision(dir: string, collections: CollectionView[]) {
  const result = new Map<string, string[]>();
  const dbPath = join(dirname(dir), "release-drafts.sqlite");
  if (basename(dir) !== "collections" || !existsSync(dbPath)) return result;
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const reviewed = new Map(collections.filter(c => !c.generation?.customCollection && Object.keys(c.imageFeedback).length).map(c => [c.id, c]));
    for (const row of db.prepare("SELECT body, checksum FROM drafts ORDER BY rowid DESC").iterate() as Iterable<Opinion>) {
      if (checksum(row.body) !== row.checksum) continue;
      const d = JSON.parse(row.body) as ReleaseDraft;
      const c = reviewed.get(d.collectionId);
      if (!c || d.privacy !== "public" || !d.metadata?.works) continue;
      for (const pick of d.picks) {
        const slot = pick.frame + "-" + pick.variant;
        const id = c.id + "/" + slot;
        const f = c.frames.find(v => v.frame === pick.frame && v.variant === pick.variant);
        const work = d.metadata.works[pick.frame];
        const path = f?.image && safeImagePath(dir, c.id, f.image);
        if (!path || !c.imageFeedback[slot] || result.has(id) || work?.sha256 !== pick.sha256) continue;
        const observed = ["alt", "light", "hair", "tags", "palette"].flatMap(k => {
          const value = work.fields?.[k]?.vision;
          if (typeof value === "string") return [k + ": " + value];
          return Array.isArray(value) && value.every(x => typeof x === "string") ? [k + ": " + value.join(", ")] : [];
        });
        if (observed.length && await readFile(path).then(b => checksum(b) === work.sha256).catch(() => false)) result.set(id, observed);
      }
    }
  } finally { db.close(); }
  return result;
}
async function libraryInput(dir: string, batches?:string) {
  const { collections } = await planningHistory(dir, Infinity, batches);
  return libraryTaste(collections, dir, await previousVision(dir, collections).catch(() => new Map()));
}

export interface TasteRefreshDeps {
  batchesDir?: string;
  evidence?: () => Promise<TasteObservation[]>;
  analyze?: (prompt: string, schema: object, signal: AbortSignal) => Promise<{
    json: unknown; ms: number; tokens: { input: number; output: number; total: number } | null;
  }>;
}
const analyze = (prompt: string, schema: object, signal: AbortSignal) =>
  runCodex(prompt, schema, 300_000, undefined, {}, { isolated: true, signal });

const phases = new Map<string, { abort: AbortController; running: boolean }>();
function canRetry(state: State, prepared: ReturnType<typeof prepareTasteAnalysis>) {
  if (!prepared.records || state.attemptedHash !== prepared.hash || state.latest?.hash === prepared.hash) return false;
  // Older saved failures recorded only a message. Recognize the known outcomes
  // as a one-time migration path until the next attempt records its own kind.
  return state.retryableFailure ?? /отменён пользователем|timed out|not valid JSON|wrote no final message|output[-_]schema|response_format|JSON schema|Некорректный ответ анализа|рекомендация Codex|ссылается на работу вне набора/i.test(state.error ?? "");
}

function prepare(rows: TasteObservation[], version?: TasteVersion) {
  const sources = new Set(rows.map(r => r.source));
  const previous = usableFindings(version?.findings ?? [], sources)
    .filter(f => [...f.support,...f.counter,...(f.otherEvidence ?? [])].every(c => sources.has(c.source)));
  return prepareTasteAnalysis(rows, previous);
}

function view(state: State, rows: TasteObservation[], running: boolean): TasteAnalysisView {
  const prepared = prepare(rows, state.accepted);
  const previous = state.latest?.hashes ?? {};
  const newCount = Object.entries(prepared.hashes).filter(([id, hash]) => previous[id] !== hash).length;
  const removedCount = Object.keys(previous).filter(k => !(k in prepared.hashes)).length;
  const stale = state.pending && state.pending.hash !== prepared.hash;
  const error = state.error ?? (!running && state.lastAttempt && state.attemptedHash !== state.latest?.hash
    ? "Анализ был прерван. Принятая версия сохранена." : undefined);
  const proposals = state.pending?.proposals ?? [];
  const status = running ? "running" : stale ? "stale" : error ? "error"
    : proposals.some(p => p.kind !== "unchanged") ? "review" : !rows.length ? "empty"
    : newCount || removedCount ? "new" : "current";
  const hypothetical = new Map(state.accepted?.findings.map(f => [f.id, f]) ?? []);
  for (const p of proposals) {
    if (p.kind === "removed") hypothetical.delete(p.id);
    else if (p.finding) hypothetical.set(p.id, { ...p.finding,
      excluded: hypothetical.get(p.id)?.excluded ?? p.finding.excluded });
  }
  const previewVersion = { id: 0, at: "", findings: [...hypothetical.values()] };
  return { revision: state.revision, status,
    plannerIds: state.accepted ? acceptedTasteContext(state.accepted, []).ids : [],
    proposedPlannerIds: acceptedTasteContext(previewVersion, []).ids,
    technicalRisks: technicalTasteRisks(state.accepted), lastAttempt: state.lastAttempt, lastAnalysis: state.latest?.at,
    accepted: state.accepted, history: state.history, proposals, stats: state.latest?.stats, error,
    workCount: rows.filter(r => r.local?.image).length, newCount, removedCount,
    canAnalyze: !running && prepared.records > 0 && prepared.hash !== state.attemptedHash,
    canRetry: !running && canRetry(state, prepared) };
}

function acceptVersion(state: State, findings: TasteFinding[]) {
  if (findings.length > maxFindings) throw new Error("Сократите профиль до 30 рекомендаций");
  if (state.accepted) state.history = [state.accepted, ...state.history].slice(0, historyLimit);
  state.accepted = { id: state.revision + 1, at: now(), findings };
}

function decide(state: State, ids: string[], reject: boolean, allowExperiment: boolean, edits?: { ru?: unknown; en?: unknown; pinned?: boolean }) {
  const pending = state.pending!;
  const selected = ids.map(id => pending.proposals.find(p => p.id === id));
  if (!ids.length || selected.some(p => !p || p.kind === "unchanged")) throw new Error("Предложение уже рассмотрено");
  const next = new Map(state.accepted?.findings.map(f => [f.id, f]) ?? []);
  for (const p of selected as TasteProposal[]) {
    const previous = next.get(p.id);
    if (previous?.pinned || previous?.manual) throw new Error("Ручное предпочтение нельзя заменить анализом");
    if (reject) {
      const stamp = pending.fingerprints[p.id];
      if (stamp && p.finding) {
        state.rejected[p.id] = stamp;
        state.rejected[p.finding.category + "/" + p.finding.direction + "/" + p.finding.en.toLowerCase()] = stamp;
      } else if (p.kind === "removed" && previous) {
        const guard = "remove/" + p.id;
        state.rejected[guard] = pending.hash;
      }
    } else if (p.kind === "removed") next.delete(p.id);
    else if (p.finding) {
      const copy = edits ? preferenceCopy({ ru: edits.ru ?? p.finding.ru, en: edits.en ?? p.finding.en }) : p.finding;
      next.set(p.id, { ...p.finding, ...copy, ...(edits ? { manual: true, pinned: edits.pinned === true } : {}),
        excluded: previous?.excluded ?? p.finding.excluded,
        experiment: previous?.experiment ?? (allowExperiment && p.finding.confidence === "limited" && findingTrack(p.finding) === "artistic"),
        status: "accepted", updatedAt: now() });
    }
  }
  if (!reject) acceptVersion(state, [...next.values()]);
  pending.proposals = pending.proposals.filter(p => !ids.includes(p.id));
}

export async function tasteRefresh(directory: string, input?: unknown, deps: TasteRefreshDeps = {}): Promise<TasteAnalysisView> {
  const dir = resolve(directory);
  const evidence = deps.evidence ?? (() => libraryInput(dir, deps.batchesDir));
  if (input === undefined) return view(await load(dir), await evidence(), phases.get(dir)?.running ?? false);
  if (!input || typeof input !== "object") throw new Error("Неизвестная операция профиля");
  const action = input as Record<string, unknown>;
  if (action.action === "cancel") {
    const active = phases.get(dir);
    if (!active?.running) throw new Error("Активного анализа нет");
    active.abort.abort(new Error("Анализ отменён пользователем"));
    return view(await load(dir), await evidence(), true);
  }
  if (phases.has(dir)) throw new Error("Другая операция с профилем уже выполняется");
  const phase = { abort: new AbortController(), running: false };
  phases.set(dir, phase);
  try {
    const state = await load(dir);
    const rows = await evidence();
    const prepared = prepare(rows, state.accepted);
    const retry = action.action === "retry" || action.action === "preview-retry";
    const ticket = checksum(prepared.prompt + "/" + state.revision + (retry ? "/retry" : "/analyze"));
    if (action.action === "preview" || action.action === "preview-retry") {
      const v = view(state, rows, false);
      if (retry && !v.canRetry) throw new Error("Нет попытки, доступной для повтора");
      if (!retry && !v.canAnalyze) throw new Error("Нет новых данных для анализа");
      return { ...v, consent: { ticket, retry, chars: prepared.size, records: prepared.records, omitted: prepared.omitted,
        fields: sharedAnalysisFields, text: prepared.prompt } };
    }
    if (action.revision !== state.revision) throw new Error("Профиль изменён. Обновите открытую версию.");
    if (action.action === "analyze" || action.action === "retry") {
      if (action.consent !== true || action.ticket !== ticket) throw new Error("Обновите состав данных и подтвердите передачу текста");
      if (retry && !canRetry(state, prepared)) throw new Error("Нет попытки, доступной для повтора");
      if (!retry && (!prepared.records || state.attemptedHash === prepared.hash)) throw new Error("Данные уже анализировались");
      if (state.pending?.proposals.some(p => p.kind !== "unchanged") && state.pending.hash === prepared.hash) throw new Error("Сначала рассмотрите предложения");
      phase.running = true;
      state.lastAttempt = now();
      state.attemptedHash = prepared.hash;
      delete state.error;
      state.retryableFailure = false;
      await save(dir, state);
      state.revision++;
      let invalidResult = false;
      try {
        const result = await (deps.analyze ?? analyze)(prepared.prompt, tasteAnalysisSchema, phase.abort.signal);
        phase.abort.signal.throwIfAborted();
        const at = now();
        invalidResult = true;
        const parsed = validateTasteResult(result.json, prepared, at);
        invalidResult = false;
        const compared = compareTaste(state.accepted?.findings ?? [], parsed, state.rejected);
        compared.proposals = compared.proposals.filter(p => p.kind !== "removed" || state.rejected["remove/" + p.id] !== prepared.hash);
        const after = await evidence();
        phase.abort.signal.throwIfAborted();
        phase.running = false;
        state.latest = { at, hash: prepared.hash, hashes: prepared.hashes,
          stats: { ms: result.ms, tokens: result.tokens && typeof result.tokens.input === "number"
            && typeof result.tokens.output === "number" && typeof result.tokens.total === "number"
            ? { input: result.tokens.input, output: result.tokens.output, total: result.tokens.total } : null, chars: prepared.size } };
        state.pending = { hash: prepared.hash, ...compared };
        await save(dir, state);
        state.revision++;
        return view(state, after, false);
      } catch (e) {
        state.retryableFailure = phase.abort.signal.aborted || invalidResult
          || (e instanceof CodexError && ["CODEX_TIMEOUT", "CODEX_INVALID_JSON", "CODEX_SCHEMA_ERROR"].includes(e.code));
        // Known pre-inference failures can use the regular confirmation flow.
        if (e instanceof CodexError && ["CODEX_LAUNCH_FAILED", "CODEX_AUTH_FAILED", "CODEX_MODEL_UNAVAILABLE"].includes(e.code)) {
          delete state.attemptedHash;
        }
        state.error = phase.abort.signal.aborted ? "Анализ отменён пользователем" : e instanceof Error ? e.message.slice(0, 500) : "Ошибка Codex";
        await save(dir, state);
        state.revision++;
        return view(state, rows, false);
      }
    }
    if (action.action === "accept" || action.action === "reject" || action.action === "accept-all" || action.action === "edit-proposal") {
      if (!state.pending || state.pending.hash !== prepared.hash) throw new Error("Анализ устарел. Обновите предложения.");
      const ids = action.action === "accept-all" ? state.pending.proposals.filter(p => p.kind !== "unchanged").map(p => p.id)
        : typeof action.id === "string" ? [action.id] : [];
      decide(state, ids, action.action === "reject", action.action === "accept" || action.action === "edit-proposal", action.action === "edit-proposal" ? { ru: action.ru, en: action.en,
        pinned: action.pinned === true } : undefined);
    } else if (action.action === "edit" || action.action === "pin" || action.action === "exclude" || action.action === "experiment") {
      const current = state.accepted?.findings ?? [];
      if (typeof action.id !== "string" || !current.some(f => f.id === action.id)) throw new Error("Рекомендация отсутствует");
      acceptVersion(state, current.map(f => {
        if (f.id !== action.id) return f;
        if (action.action === "experiment" && (f.confidence !== "limited" || findingTrack(f) !== "artistic")) {
          throw new Error("Экспериментальный режим доступен только для художественной гипотезы");
        }
        const change = action.action === "edit" ? { ...preferenceCopy(action), manual: true, pinned: true }
          : action.action === "pin" ? { pinned: action.value === true }
            : action.action === "experiment" ? { experiment: action.value === true } : { excluded: action.value === true };
        return { ...f, ...change, updatedAt: now() };
      }));
      if ((action.action === "edit" || action.action === "pin") && state.pending) {
        state.pending.proposals = state.pending.proposals.filter(p => p.id !== action.id || p.kind === "unchanged");
      }
    } else if (action.action === "rollback" || action.action === "reset") {
      if (action.confirm !== true) throw new Error("Подтвердите изменение принятой версии");
      const target = state.history.find(v => v.id === action.id);
      if (action.action === "rollback" && !target) throw new Error("Версия не найдена");
      acceptVersion(state, action.action === "reset" ? (state.accepted?.findings ?? []).filter(f => f.pinned || f.manual) : target!.findings);
      delete state.pending;
    } else throw new Error("Неизвестная операция профиля");
    await save(dir, state);
    state.revision++;
    return view(state, rows, false);
  } finally { phases.delete(dir); }
}

/** Routine generation only reads accepted settings. No source scan or Codex analysis. */
export async function acceptedTaste(dir: string) {
  return (await load(dir)).accepted;
}

export function technicalTasteRisks(version?: TasteVersion) {
  return version?.findings.filter(f => findingTrack(f) === "technical") ?? [];
}

/** Use the same context and budget in the UI preview and the actual planner call. */
export function acceptedTasteContext(version: TasteVersion, explicit: readonly { id?: string; text: string }[]) {
  const entries: { line: string; id?: string }[] = explicit.flatMap(v => {
    const text = safeTasteText(v.text, 140, true);
    return text ? [{ line: "User-stated: " + text, id:v.id }] : [];
  });
  const rank = (f: TasteFinding) => f.manual || f.pinned ? 0 : f.confidence === "confirmed" ? 1 : f.confidence === "probable" ? 2 : 3;
  const findings = version.findings.filter(f => !f.excluded && findingTrack(f) === "artistic"
    && (f.manual || f.pinned || f.confidence === "confirmed" || f.confidence === "probable"
      || (f.confidence === "limited" && f.experiment))).sort((a, b) => rank(a) - rank(b));
  const tag = (f: TasteFinding) => f.manual || f.pinned ? "User-directed: " : f.confidence === "confirmed" ? "Established: "
    : f.confidence === "probable" ? "Explore when fitting: " : "Optional experiment: ";
  for (const f of findings) {
    const text = safeTasteText(f.en, 200, true);
    if (text) entries.push({ line: tag(f) + text, id: f.id });
  }
  const lines: string[] = [];
  const ids: string[] = [];
  let size = 0;
  let words = 0;
  for (const { line, id } of entries) {
    // planPrompt applies this same historical mark filter. Do not advertise a
    // suggestion there as active if Clean Face will omit it downstream.
    if (!cleanHints(line)) continue;
    const count = line.split(/\s+/).length;
    if (size + line.length > 1000 || words + count > 180) continue;
    size += line.length;
    words += count;
    lines.push("- " + line);
    if (id) ids.push(id);
  }
  return { ids, text: lines.length ? "Accepted personal taste. Advisory only. Honor the explicit brief and format first. Choose fitting ideas selectively and keep variety.\n"
    + lines.join("\n") : "" };
}

export function acceptedTasteText(version: TasteVersion, explicit: readonly { text: string }[]) {
  return acceptedTasteContext(version, explicit).text;
}
