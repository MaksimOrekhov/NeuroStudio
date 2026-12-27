import { canResolve, type Recovery } from "../src/publication.ts";
import type { Job } from "./publication.ts";
import { Changed, Closed } from "./publicationGuard.ts";
import { Failure } from "./publishing.ts";
import type { GitHub } from "./releaseRemote.ts";

// Intent is written before each external write. A missing marker on an
// exposed legacy row cannot establish that the PR request was never sent.
export function uncertainWrite(j: Job): Recovery["operation"] | undefined {
  if (j.pr || j.merged) return;
  if (j.requestingPR || (j.exposed && j.requestingPR === undefined)) return "create";
  if (j.exposed && !j.pushed) return "push";
}

export function beginRecovery(j: Job, cancelling: boolean) {
  j.recovery ??= {
    operation: uncertainWrite(j) ?? "branch",
    attempts: 0, absent: 0, paused: false, cancelling,
  };
  if (cancelling) j.recovery.cancelling = true;
  j.stage = "reconciling";
  j.due = 0;
  delete j.reconcile;
  delete j.resume;
  j.message = cancelling ? "Отмена ожидает проверки GitHub." : "Ответ GitHub не получен. Проверяем результат.";
}

const delays = [3000, 6000, 12000, 24000];

// No remote writes here. Only a verified result can advance the FIFO.
// A manual decision is good for one read and is never replayed on restart.
export async function inspectRecovery(
  j: Job, remote: GitHub, signal: AbortSignal, manual: boolean, resolve: boolean, now?: number,
): Promise<"save" | "cancel" | "closed"> {
  const r = j.recovery!;
  const attested = resolve && canResolve(r, j.pr);
  r.attempts++;
  delete r.open;
  const wait = (reason: string, pause = false) => {
    const delay = delays[r.attempts - 1];
    r.paused = manual || pause || !delay;
    j.due = r.paused ? 0 : (now !== undefined && Number.isFinite(now) ? now : Date.now()) + delay;
    j.message = reason + (r.paused ? " Ожидаем вашей проверки." : " Повтор через " + delay/1000 + " с.");
  };
  try {
    const check = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
    const state = await remote.inspect(j, check);
    check.throwIfAborted();
    if (state.head && state.head !== j.proof?.sha)
      throw new Changed("Коммит ветки отличается от подтверждённого.");
    if (state.pr) j.pr = state.pr;
    if (state.merged) {
      j.merged = state.merged;
      j.stage = "deploying";
    } else if (state.pr) {
      if (r.cancelling) {
        r.open = true;
        r.absent = 0;
        wait("PR открыт. Для отмены закройте его на GitHub без слияния.", true);
        return "save";
      }
      j.stage = "checking";
      j.pushed = true;
    } else if (j.pr) {
      throw new Changed("Ранее найденный PR недоступен.");
    } else if (r.operation === "create" || (r.operation === "push" && !state.head)) {
      // A negative list result cannot prove a timed-out POST did not commit.
      if (attested) return "cancel";
      r.absent++;
      wait(r.operation === "create" ? "GitHub пока не показывает PR." : "GitHub пока не показывает ветку.");
      return "save";
    } else if (r.cancelling) {
      return "cancel";
    } else {
      j.pushed = true;
      j.stage = "creating";
    }
    delete j.recovery;
    delete j.message;
    j.polls = j.failures = j.cycles = j.due = 0;
  } catch (e) {
    signal.throwIfAborted();
    if (e instanceof Closed) return r.cancelling ? "cancel" : "closed";
    r.absent = 0;
    const reason = e instanceof Changed || e instanceof Failure ? e.message : "GitHub недоступен.";
    const action = e instanceof Changed && j.pr && !j.divergence ? " Откройте PR и проверьте его перед отменой." : "";
    wait(reason + action, e instanceof Changed);
  }
  return "save";
}
