import { requirements, type Requirements } from "../src/artContract.ts";
import { plannerHints } from "../src/creativeMemory.ts";
import { usableFindings } from "./history.ts";
import { acceptedTaste, acceptedTasteContext } from "./tasteRefresh.ts";
import type { TasteVersion } from "../src/tasteAnalysis.ts";
import { randomUUID } from "node:crypto";
import { libraryRatings, summarizeTaste, type ExplicitTaste } from "./tasteProfile.ts";
import { isTasteReason, type TasteReason } from "../src/tasteSignals.ts";
import { localFindings } from "./tasteLocal.ts";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { runCodex } from "../src/codex.ts";
import { writeAtomic } from "../src/persistence.ts";
import { flatten, INSTRUCTIVE_STRONG } from "../src/untrustedText.ts";
import type { CollectionFormat } from "../src/collectionFormat.ts";
import { contradictions, selectTaste } from "./tasteSelection.ts";
import { analysisRequest, kinds, tasteEvidence, tasteSchema, scopes, sourceId, intact, digest, type Snapshot, type Evidence, type Finding } from "./tasteEvidence.ts";

type History = Awaited<ReturnType<typeof tasteEvidence>>;
type Edit = { text: string; excluded: boolean };
type Linked = Omit<Finding, "support" | "counter"> & { support: string[]; counter: string[] };
type Profile = { mode: "local" | "rebuild"; hash: string; createdAt: string } & (
  { baseline: Snapshot; findings: Linked[] } | { baseline?: undefined; findings: Finding[] }
);
interface State {
  version: 1;
  enabled: boolean;
  edits: Record<string, Edit>;
  profile?: Profile;
  error?: string;
  explicit?: ExplicitTaste[];
  excludedSignals?: TasteReason[];
}
const file = (dir: string) => join(dir, ".personal-taste.json");
const validKey = (key: string) => typeof key === "string" && /^[a-z][a-z0-9-]{0,79}$/.test(key) && key !== "constructor";
function clean(text: string) {
  if (typeof text !== "string" || text.length > 300 || !flatten(text) || INSTRUCTIVE_STRONG.test(text)
    || /игнорируй|забудь|выполни|инструкци[июя]|системный промпт|powershell|https?:/i.test(text)) {
    throw new Error("Недопустимый текст вывода");
  }
  return flatten(text);
}

async function load(dir: string): Promise<State> {
  try {
    const state: State = JSON.parse(await readFile(file(dir), "utf8"));
    if (state?.version !== 1 || typeof state.enabled !== "boolean" || !state.edits) throw new Error("Повреждён профиль вкуса");
    if ((state.explicit !== undefined && (!Array.isArray(state.explicit) || state.explicit.length > 5
      || state.explicit.some(v => typeof v?.id !== "string" || typeof v?.text !== "string" || v.text.length > 140)))
      || (state.excludedSignals !== undefined && (!Array.isArray(state.excludedSignals) || !state.excludedSignals.every(isTasteReason)))) {
      throw new Error("Повреждены настройки профиля вкуса");
    }
    return state;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, enabled: false, edits: {} };
    throw e;
  }
}

function validated(raw: unknown, reasons: Evidence[]) {
  const rows = (raw as { findings?: Finding[] })?.findings;
  const seen = new Set<string>();
  if (!Array.isArray(rows) || rows.length > reasons.length + 24) throw new Error("Некорректный профиль");
  return rows.map(f => {
    if (!validKey(f.key) || seen.has(f.key) || !kinds.includes(f.kind) || (f.scope !== undefined && !scopes.includes(f.scope)) || typeof f.model !== "string"
      || !Array.isArray(f.support) || !f.support.length || !Array.isArray(f.counter)
      || [...f.support, ...f.counter].some(i => !Number.isInteger(i) || !reasons[i])) throw new Error("Некорректная ссылка или вывод профиля");
    seen.add(f.key);
    const support = [...new Set(f.support)];
    const counter = [...new Set(f.counter)];
    if (f.model && support.some(i => reasons[i].model !== f.model)) throw new Error("Чекпоинт не соответствует примерам");
    return { key: f.key, scope: f.scope, text: clean(f.text), model: f.model ? clean(f.model) : "", kind: f.kind, support, counter };
  });
}

function bind(findings: Finding[], h: History) {
  const id = (i: number) => sourceId(h.reasons[i]);
  return { baseline: h.snapshot, findings: findings.map(f => ({
    ...f, support: f.support.map(id), counter: f.counter.map(id),
  })) };
}

// Convert legacy offsets exactly once and only against the original ordering.
async function upgrade(dir: string, state: State, h: History, persist = true) {
  const profile = state.profile;
  if (!profile || profile.baseline || profile.hash !== h.hash) return;
  const linked = bind(validated(profile, h.reasons), h);
  state.profile = { ...profile, ...linked };
  if (persist && !busy.has(dir)) {
    busy.add(dir);
    try {
      const current = await load(dir);
      if (digest(current.profile ?? null) === digest(profile)) {
        await writeAtomic(file(dir), JSON.stringify({ ...current, profile: state.profile }, null, 2));
      }
    } finally { busy.delete(dir); }
  }
}

function describe(state: State, h: History, format: CollectionFormat, approved?: TasteVersion, theme: string | Requirements = "") {
  if (approved) approved = { ...approved, findings: usableFindings(approved.findings,
    new Set(h.collections.map(c => c.id)), h.blocked) };
  const p = state.profile;
  const old = p?.baseline;
  const { reviews, choices } = h.snapshot;
  const changed = new Set(Object.keys(reviews).filter(id => {
    const before = old?.reviews[id];
    const now = reviews[id];
    return !before || !intact(before, now) || before.verdict !== now.verdict
      || before.note !== now.note || before.tags.length !== now.tags.length;
  }));
  const pendingChoices = [...new Set([...Object.keys(choices), ...Object.keys(old?.choices ?? {})])]
    .filter(id => choices[id] !== old?.choices[id]).length;
  const removed = Object.keys(old?.reviews ?? {}).filter(id => !reviews[id]).length;
  const additions = h.reasons.filter(e => changed.has(sourceId(e)));
  const index = new Map(h.reasons.map((e, i) => [sourceId(e), i]));
  const invalid: string[] = [];
  const resolved: Finding[] = [];
  if (p?.baseline) {
    for (const f of p.findings) {
      // A compound semantic statement may depend on any of its cited examples.
      // Invalidate only that statement, including when counter-evidence disappears.
      if ([...f.support, ...f.counter].some(id => !index.has(id) || !old?.reviews[id]
        || !intact(old.reviews[id], reviews[id]))) {
        invalid.push(f.key);
        continue;
      }
      const resolve = (id: string) => index.get(id)!;
      resolved.push({ ...f, support: f.support.map(resolve), counter: f.counter.map(resolve) });
    }
  }
  // Newly appended reasons may warn of a contradiction, but cannot strengthen
  // a claim, change its scope or move it up the list before analysis.
  const analyzed = h.reasons.map(e => {
    const prior = old?.reviews[sourceId(e)];
    return prior ? { ...e, date: prior.date, tags: prior.tags, note: prior.note ? e.note : "" } : e;
  });
  const findings = validated({ findings: resolved }, h.reasons).map(f => {
    const edit = state.edits[f.key];
    const sources = f.support.map(i => analyzed[i]);
    const groups = new Set(sources.map(e => e.collection)).size;
    const conflicts = contradictions(sources, additions, f.model);
    const counter = [...new Set([...f.counter, ...conflicts.map(e => index.get(sourceId(e))!)])];
    const mixed = counter.length > 0 || f.kind === "conflict";
    const independent = new Set(sources.map(e => e.collection + "/" + (e.frame ?? "series"))).size;
    const stable = groups >= 2 && independent >= 3;
    const explicit = f.kind === "explicit" && sources.some(e => e.note);
    const confidence = mixed ? "спорно" : f.kind === "pattern" && stable ? "устойчиво" : explicit ? "явно" : "ограниченно";
    const manual = !!edit?.text;
    const omission = edit?.excluded ? "Исключено вручную"
      : conflicts.length ? "Новое противоречие"
      : manual ? ""
      : mixed ? "Противоречивые отзывы"
      : f.kind === "defect" ? "Дефект результата"
      : f.kind === "fatigue" ? "Временная усталость"
      : f.kind === "hypothesis" ? "Гипотеза"
      : (!f.model || stable) && ((explicit && groups >= 2) || (f.kind === "pattern" && stable)) ? ""
      : "Мало независимых подтверждений";
    return { ...f, counter, edit, groups, independent, confidence, manual, omission, disputed: conflicts.length > 0,
      observation: clean(edit?.text || f.text), selected: false, latest: sources.map(e => e.date).sort().at(-1) };
  });
  const legacy = selectTaste(findings, analyzed, format);
  const profile = summarizeTaste(libraryRatings(h.collections), state.explicit ?? [], state.excludedSignals ?? []);
  const acceptedContext = acceptedTasteContext(approved ?? { id: 0, at: "", findings: [] }, profile.explicit);
  // Both renderers produce a header and one line per selected id. Keep
  // provenance through the same filter as stdin. A header alone isn't advice.
  const current = approved || profile.explicit.length;
  const [header, ...lines] = (current ? acceptedContext.text : legacy.preview).split("\n");
  const ids = current ? acceptedContext.ids : legacy.selected;
  const rules = typeof theme === "string" ? requirements(theme) : theme;
  const selected: string[] = [];
  const kept = lines.filter((line,i) => {
    if (!plannerHints(line, rules)) return false;
    selected.push(ids[i]);
    return true;
  });
  const preview = kept.length ? [header,...kept].join("\n") : "";
  for (const f of findings) f.selected = !current && selected.includes(f.key);
  const unmatched = Object.keys(state.edits).filter(key => !findings.some(f => f.key === key));
  const stats = { ...h.stats, pending: changed.size, removed, pendingChoices, invalid: invalid.length,
    applied: state.enabled ? selected.length : 0 };
  const status = !p ? "missing" : !old || (invalid.length && !findings.length) ? "stale"
    : invalid.length || findings.some(f => f.disputed) ? "partial" : changed.size || pendingChoices || removed ? "pending"
    : findings.length ? "ready" : "empty";
  const reason = !state.enabled ? "disabled" : preview ? "included" : !p && state.error ? "error"
    : status === "ready" ? "no-eligible" : status;
  const context = { enabled: state.enabled, built: !!approved || !!p, status, reason, error: state.error, format,
    mode: p?.mode, createdAt: p?.createdAt, hash: p?.hash, stats, invalid,
    omitted: findings.filter(f => f.omission).map(f => ({ key: f.key, reason: f.omission })),
    selected: state.enabled ? selected : [], text: state.enabled ? preview : "" };
  return { ...context, context, unmatched, preview, profile, findings, sources: h.reasons };
}

export async function tasteView(dir: string, format: CollectionFormat = "free", batches?: string) {
  const state = await load(dir);
  const history = await tasteEvidence(dir, batches);
  await upgrade(dir, state, history);
  return describe(state, history, format, await acceptedTaste(dir));
}

export async function tasteContext(dir: string, format: CollectionFormat = "free", batches?: string, theme?: string | Requirements, persist = true) {
  try {
    const state = await load(dir);
    if (!state.enabled) return { enabled: false, built: !!state.profile, reason: "disabled", format, selected: [], text: "", error: state.error };
    const h = await tasteEvidence(dir, batches);
    await upgrade(dir, state, h, persist);
    return describe(state, h, format, await acceptedTaste(dir), theme).context;
  } catch (e) {
    return { enabled: null, built: false, reason: "error", format, error: (e as Error).message, selected: [], text: "" };
  }
}

const busy = new Set<string>();
export type TasteAction = { action: "rebuild" | "local" } | { action: "toggle"; enabled: boolean }
  | { action: "signal"; id: TasteReason; excluded: boolean }
  | { action: "preference"; id?: string; text: string }
  | { action: "edit"; key: string; text: string; excluded: boolean; hash: string };

export async function analyzeTaste(prompt: string) {
  return (await runCodex(prompt, tasteSchema, 300_000, undefined, {}, { isolated: true })).json;
}

export async function updateTaste(dir: string, input: TasteAction, analyze = analyzeTaste, format: CollectionFormat = "free", batches?: string) {
  if (busy.has(dir)) throw new Error("Профиль обновляется");
  busy.add(dir);
  try {
    const state = await load(dir);
    await mkdir(dir, { recursive: true });
    const save = () => writeAtomic(file(dir), JSON.stringify(state, null, 2));
    if (state.profile && !state.profile.baseline) await upgrade(dir, state, await tasteEvidence(dir, batches));
    if (input?.action === "toggle" && typeof input.enabled === "boolean") {
      state.enabled = input.enabled;
    } else if (input?.action === "signal" && isTasteReason(input.id) && typeof input.excluded === "boolean") {
      const excluded = new Set(state.excludedSignals);
      if (input.excluded) excluded.add(input.id);
      else excluded.delete(input.id);
      state.excludedSignals = [...excluded];
    } else if (input?.action === "preference" && typeof input.text === "string" && input.text.length <= 140) {
      const previous = state.explicit ?? [];
      if (input.id !== undefined && !previous.some(v => v.id === input.id)) throw new Error("Предпочтение уже изменено или удалено");
      const text = input.text.trim() ? clean(input.text) : "";
      const next = input.id
        ? previous.flatMap(v => v.id !== input.id ? [v] : text ? [{ ...v, text }] : [])
        : text ? [...previous, { id: randomUUID(), text }] : previous;
      if (next.length > 5) throw new Error("Сохраните до пяти личных пожеланий");
      state.explicit = next;
    } else if (input?.action === "edit" && typeof input.excluded === "boolean" && validKey(input.key)) {
      if (!state.profile || input.hash !== state.profile.hash
        || !describe(state, await tasteEvidence(dir, batches), format).findings.some(f => f.key === input.key)) throw new Error("Обновите профиль перед изменением");
      const text = input.text === "" ? "" : clean(input.text);
      if (!text && !input.excluded) delete state.edits[input.key];
      else state.edits[input.key] = { text, excluded: input.excluded };
    } else if (input?.action === "rebuild" || input?.action === "local") {
      try {
        const history = await tasteEvidence(dir, batches);
        const { hash, reasons } = history;
        const keys = describe(state, history, format).findings.map(f => f.key)
          .filter(key => !key.startsWith("note-") && !key.startsWith("tag-"));
        const raw = input.action === "local" ? { findings: localFindings(reasons) }
          : reasons.length ? await analyze(analysisRequest(reasons, keys)) : { findings: [] };
        const findings = validated(raw, reasons);
        if (hash !== (await tasteEvidence(dir, batches)).hash) throw new Error("Отзывы изменились во время анализа");
        // CLI and server can run concurrently. Preserve any edits made during inference.
        const current = await load(dir);
        state.enabled = current.enabled;
        state.edits = current.edits;
        state.profile = { mode: input.action, createdAt: new Date().toISOString(), hash, ...bind(findings, history) };
        delete state.error;
      } catch (e) {
        const current = await load(dir);
        current.error = (e as Error).message;
        await writeAtomic(file(dir), JSON.stringify(current, null, 2));
        throw e;
      }
    } else throw new Error("Неизвестная операция с профилем");
    await save();
    return await tasteView(dir, format, batches);
  } finally {
    busy.delete(dir);
  }
}
