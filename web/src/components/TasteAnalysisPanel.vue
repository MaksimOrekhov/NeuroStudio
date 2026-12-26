<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from "vue";
import { imageUrl, tasteAnalysisRequest } from "../api";
import { findingSection, findingTrack, tasteConfidence, type TasteAnalysisView, type TasteFinding, type TasteProposal } from "../../../src/tasteAnalysis";
import TasteFindingCard from "./TasteFindingCard.vue";

const props = defineProps<{ enabled: boolean; selected: string[] }>();
const emit = defineEmits<{ changed: [] }>();
const view = ref<TasteAnalysisView>();
const error = ref("");
const running = ref(false);
const busy = ref(false);
const cancelling = ref(false);
const consent = ref<TasteAnalysisView["consent"]>();
const edit = ref<{ id: string; proposal: boolean; ru: string; en: string; pinned: boolean }>();
const history = ref<number>();
const modal = ref<HTMLDialogElement>();
const confirmation = ref<{ action: string; id?: number; question: string }>();
const labels: Record<TasteAnalysisView["status"], string> = {
  empty: "Недостаточно данных", current: "Профиль актуален", new: "Есть новые оценки",
  running: "Выполняется анализ", review: "Требуется проверка", stale: "Анализ устарел", error: "Ошибка анализа",
};
const kinds: Record<TasteProposal["kind"], string> = {
  new: "Новое", changed: "Изменилось", weakened: "Ослабло", conflict: "Противоречие",
  removed: "Предлагается удалить", unchanged: "Без изменений",
};
const reviewable = computed(() => view.value?.proposals.filter(p => p.kind !== "unchanged") ?? []);
const unchanged = computed(() => view.value?.proposals.filter(p => p.kind === "unchanged") ?? []);
const sections = { artistic: "Художественные предпочтения", technical: "Технические риски",
  limited: "Гипотезы", mixed: "Противоречивые наблюдения" } as const;
const sectionIds = Object.keys(sections) as (keyof typeof sections)[];
const proposedGroups = computed(() => sectionIds.map(id => ({ id, name: sections[id], proposals: reviewable.value.filter(p => {
  const finding = p.finding ?? p.previous;
  return finding && findingSection(finding) === id;
}) })).filter(g => g.proposals.length));
const activeGroups = computed(() => sectionIds.map(id => ({ id, name: sections[id],
  findings: view.value?.accepted?.findings.filter(f => findingSection(f) === id) ?? [],
})).filter(g => g.findings.length));
function planningLabel(f: TasteFinding, proposal = false) {
  if (findingTrack(f) === "technical") return "Только для проверки готового кадра";
  if (f.excluded) return "Исключено из запроса";
  if (proposal) {
    if (f.confidence === "limited") return "Гипотеза войдёт только при индивидуальном принятии";
    if (f.confidence === "mixed") return "В запросе только после ручного решения";
    return view.value?.proposedPlannerIds?.includes(f.id) ? "Подходит для запроса после принятия" : "Не входит в предварительную сводку";
  }
  if (!props.enabled) return "Профиль выключен";
  return props.selected.includes(f.id) ? "Входит в предварительную сводку" : "Не передаётся планировщику";
}
const selectedVersion = computed(() => view.value?.history.find(v => v.id === history.value));
const comparison = computed(() => {
  const prior = selectedVersion.value?.findings ?? [];
  const current = view.value?.accepted?.findings ?? [];
  return [...new Set([...prior, ...current].map(f => f.id))].map(id => ({
    id, before: prior.find(f => f.id === id), after: current.find(f => f.id === id),
  }));
});
const date = (value?: string) => value ? new Date(value).toLocaleString("ru") : "—";

async function request(action?: Record<string, unknown>, changes = false) {
  if (busy.value) return false;
  busy.value = true;
  error.value = "";
  try {
    view.value = await tasteAnalysisRequest(action ? { ...action, revision: view.value?.revision } : undefined);
    if (changes) emit("changed");
    return true;
  } catch (e) {
    error.value = (e as Error).message;
    return false;
  } finally { busy.value = false; }
}

function closeModal() { consent.value = undefined; edit.value = undefined; confirmation.value = undefined; }
watch(() => Boolean(consent.value || edit.value || confirmation.value), async open => {
  await nextTick();
  if (open && modal.value && !modal.value.open) modal.value.showModal();
  else if (!open && modal.value?.open) modal.value.close();
});
onMounted(() => request());
async function preview(retry = false) {
  if (await request({ action: retry ? "preview-retry" : "preview" })) consent.value = view.value?.consent;
}
async function analyze() {
  const approved = consent.value;
  if (!approved) return;
  consent.value = undefined;
  running.value = true;
  try { await request({ action: approved.retry ? "retry" : "analyze", consent: true, ticket: approved.ticket }); }
  finally { running.value = false; cancelling.value = false; }
}
async function cancel() {
  if (cancelling.value) return;
  cancelling.value = true;
  try { await tasteAnalysisRequest({ action: "cancel" }); }
  catch (e) { error.value = (e as Error).message; cancelling.value = false; }
}
function beginEdit(f: TasteFinding, proposal: boolean) {
  edit.value = { id: f.id, ru: f.ru, en: f.en, pinned: f.pinned, proposal };
}
async function saveEdit() {
  if (!edit.value) return;
  if (await request({ ...edit.value, action: edit.value.proposal ? "edit-proposal" : "edit" }, true)) edit.value = undefined;
}
async function confirmAction() {
  if (!confirmation.value) return;
  if (await request({ ...confirmation.value, confirm: true }, true)) {
    confirmation.value = undefined;
    history.value = undefined;
  }
}
function citeUrl(c: { location?: { collection: string; image?: string } }) {
  return c.location?.image ? imageUrl(c.location.collection, c.location.image, true) : "";
}
</script>

<template>
  <section class="analysis-panel" aria-label="Обновление профиля">
    <div class="bar">
      <h4>Анализ вкуса</h4>
      <span class="chip" role="status">{{ running ? labels.running : view ? labels[view.status] : 'Загружается' }}</span>
      <button class="link" :disabled="busy || !view?.canAnalyze" @click="preview()">Обновить профиль вкуса</button>
      <button v-if="view?.canRetry && !running" class="link" :disabled="busy" @click="preview(true)">Повторить анализ</button>
      <button v-if="running || view?.status === 'running'" class="link" :disabled="cancelling" @click="cancel">Отменить анализ</button>
      <button v-else class="link muted" :disabled="busy" @click="request()">Проверить статус</button>
    </div>
    <p v-if="view" class="muted small">
      Работ с обратной связью {{ view.workCount }} · новых или изменённых {{ view.newCount }} · удалено {{ view.removedCount }}
    </p>
    <p v-if="view" class="muted small">Последний анализ {{ date(view.lastAnalysis) }} · принято {{ date(view.accepted?.at) }}</p>
    <p v-if="error || view?.error" class="note warn" role="alert">{{ error || view?.error }}</p>
    <p v-if="view?.status === 'stale'" class="note warn">Отзывы изменились. Чтобы принять изменения, запустите обновление профиля.</p>

    <details v-if="reviewable.length" open class="portion">
      <summary>Предложения Codex · {{ reviewable.length }}</summary>
      <button class="link" :disabled="busy || view?.status === 'stale'"
        @click="confirmation = { action:'accept-all', question:'Сохранить все предложения, включая изменения уверенности и удаления? Гипотезы можно отдельно включить в запрос.' }">Принять все</button>
      <details v-for="group in proposedGroups" :key="group.id" open class="portion">
        <summary>{{ group.name }} · {{ group.proposals.length }}</summary>
      <article v-for="p in group.proposals" :key="p.id" class="item">
        <p class="muted">{{ kinds[p.kind] }}</p>
        <TasteFindingCard v-if="p.finding || p.previous" :finding="p.finding ?? p.previous!" :cite-url="citeUrl"
          :planning="p.finding ? planningLabel(p.finding, true) : 'Удаление из профиля'" />
        <p v-if="p.finding && p.previous" class="muted">Прежняя версия · {{ p.previous.ru }} ({{ tasteConfidence[p.previous.confidence] }})</p>
        <div class="bar">
          <button class="link" :disabled="busy || view?.status === 'stale'" @click="request({action:'accept', id:p.id},true)">{{ p.finding && findingSection(p.finding) === 'limited' ? 'Принять как гипотезу' : 'Принять' }}</button>
          <button v-if="p.finding" class="link" :disabled="busy || view?.status === 'stale'" @click="beginEdit(p.finding,true)">Редактировать</button>
          <button class="link" :disabled="busy || view?.status === 'stale'" @click="request({action:'reject', id:p.id},true)">Отклонить</button>
        </div>
      </article>
      </details>
    </details>
    <details v-if="unchanged.length" class="portion">
      <summary>Без изменений · {{ unchanged.length }}</summary>
      <p v-for="p in unchanged" :key="p.id">{{ (p.finding ?? p.previous)?.ru }}</p>
    </details>

    <details v-if="activeGroups.length" class="portion">
      <summary>Принятые предпочтения · {{ view?.accepted?.findings.length }}</summary>
      <details v-for="g in activeGroups" :key="g.id">
        <summary>{{ g.name }} · {{ g.findings.length }}</summary>
        <article v-for="f in g.findings" :key="f.id" class="item">
          <TasteFindingCard :finding="f" :cite-url="citeUrl" :planning="planningLabel(f)" />
          <div class="bar">
            <button class="link" :disabled="busy" @click="beginEdit(f,false)">Редактировать</button>
            <button class="link" :disabled="busy" @click="request({action:'pin',id:f.id,value:!f.pinned},true)">{{ f.pinned ? 'Снять закрепление' : 'Закрепить' }}</button>
            <button v-if="findingSection(f) === 'limited' && !f.pinned && !f.manual" class="link" :disabled="busy"
              @click="request({action:'experiment',id:f.id,value:!f.experiment},true)">{{ f.experiment ? 'Убрать из экспериментов' : 'Включить как эксперимент' }}</button>
            <button v-if="findingTrack(f) === 'artistic'" class="link" :disabled="busy" @click="request({action:'exclude',id:f.id,value:!f.excluded},true)">{{ f.excluded ? 'Вернуть в планирование' : 'Исключить из планирования' }}</button>
          </div>
        </article>
      </details>
    </details>
    <details v-if="view?.accepted" class="portion">
      <summary>История профиля · {{ view.history.length }} прежних версий</summary>
      <label v-if="view.history.length">Сравнить с текущей
        <select v-model="history" aria-label="Предыдущая версия">
          <option :value="undefined">Выберите версию</option>
          <option v-for="v in view.history" :key="v.id" :value="v.id">{{ date(v.at) }} · {{ v.findings.length }} рекомендаций</option>
        </select>
      </label>
      <div v-if="selectedVersion" class="version">
        <div class="pair muted"><span>Предыдущая версия</span><span>Текущая версия</span></div>
        <div v-for="row in comparison" :key="row.id" class="pair">
          <span>{{ row.before?.ru || '—' }}<small v-if="row.before"> · {{ tasteConfidence[row.before.confidence] }}{{ row.before.excluded ? ' · исключено' : '' }}</small></span>
          <span>{{ row.after?.ru || '—' }}<small v-if="row.after"> · {{ tasteConfidence[row.after.confidence] }}{{ row.after.excluded ? ' · исключено' : '' }}</small></span>
        </div>
        <button class="link" :disabled="busy" @click="confirmation={action:'rollback',id:selectedVersion.id,question:'Восстановить эту версию профиля? Текущая версия останется в истории.'}">Откатить к этой версии</button>
      </div>
      <button class="link" :disabled="busy" @click="confirmation={action:'reset',question:'Сбросить автоматические рекомендации? Ручные и закреплённые будут сохранены.'}">Сбросить автоматические рекомендации</button>
    </details>

    <Teleport to="body">
      <dialog ref="modal" class="taste-modal" :aria-label="consent ? 'Передача текста в Codex' : edit ? 'Редактировать предпочтение' : 'Подтверждение профиля'"
        @cancel.prevent="closeModal" @click.self="closeModal">
        <section>
          <template v-if="consent">
            <h3>Передача текста в Codex</h3>
            <p v-if="consent.retry">Повтор анализа отправит новый запрос. Проверьте данные перед подтверждением.</p>
            <p>Один запрос OpenAI через Codex CLI. В запросе {{ consent.records }} записей и {{ consent.chars }} символов.</p>
            <p v-if="consent.omitted">Остались вне запроса {{ consent.omitted }} записей из-за ограничения объёма.</p>
            <ul><li v-for="field in consent.fields" :key="field">{{ field }}</li></ul>
            <p>Фото и файлы изображений остаются на компьютере.</p>
            <details><summary>Посмотреть полный текст запроса</summary><pre>{{ consent.text }}</pre></details>
            <div class="bar"><button class="btn primary" @click="analyze">{{ consent.retry ? 'Подтвердить повтор анализа' : 'Подтвердить текстовый анализ' }}</button><button class="link" @click="consent=undefined">Отмена</button></div>
          </template>
          <form v-else-if="edit" @submit.prevent="saveEdit">
            <h3>Редактировать предпочтение</h3>
            <label>Для интерфейса<textarea v-model="edit.ru" maxlength="180" /></label>
            <label>Английская формулировка<textarea v-model="edit.en" maxlength="200" /></label>
            <label v-if="edit.proposal" class="bar"><input v-model="edit.pinned" type="checkbox" /> Закрепить</label>
            <p v-if="error" role="alert">{{ error }}</p>
            <div class="bar"><button class="btn primary" :disabled="busy">Сохранить правку</button><button type="button" class="link" @click="edit=undefined">Отмена</button></div>
          </form>
          <template v-else-if="confirmation">
            <h3>Подтверждение профиля</h3><p>{{ confirmation.question }}</p>
            <p v-if="error" role="alert">{{ error }}</p>
            <div class="bar"><button class="btn primary" :disabled="busy" @click="confirmAction">Подтвердить</button><button class="link" @click="confirmation=undefined">Отмена</button></div>
          </template>
        </section>
      </dialog>
    </Teleport>
  </section>
</template>

<style scoped>
.analysis-panel { margin-top: 16px; }
h3,h4 { margin: 0; }
.bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; }
p { margin: 8px 0; }
.portion, .item { margin-top: 10px; }
summary { cursor: pointer; }
.item { padding: 10px 12px; border: 1px solid var(--line); background: var(--panel-2); border-radius: 10px; overflow-wrap: anywhere; }
.item > p:first-child { margin-top: 0; }
.version { margin: 8px 0; }
.pair { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; padding: 6px 0; border-bottom: 1px solid var(--line); overflow-wrap: anywhere; }
.taste-modal::backdrop { background: #070810bf; }
.taste-modal { width: min(660px, calc(100vw - 28px)); max-height: 88vh; overflow: auto; padding: 0; background: #191a23; border: 1px solid #484357; border-radius: 16px; color: #f3f0fa; }
.taste-modal section { padding: clamp(14px, 3vw, 22px); }
.taste-modal .bar { margin-top: 12px; }
.taste-modal label { display: block; margin-top: 10px; }
.taste-modal textarea { display: block; width: 100%; margin-top: 4px; }
.taste-modal ul { padding-left: 20px; }
.taste-modal pre { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 260px; overflow: auto; }
</style>
