<script setup lang="ts">
import { ref, onMounted, onUnmounted, computed } from "vue";
import {observeQueue} from "../pilot"
import { canResolve, repository, stages, pullRequestUrl, type Progress } from "../../../src/publication";
const props = defineProps<{ draftId?: string }>();
defineEmits<{ open: [string]; renew: [string] }>();
const rows = ref<Progress[]>([]),
  error = ref(""),
  busy = ref(false),
  copied = ref("");
const shown = computed(() =>
  props.draftId ? rows.value.filter((j) => j.draftId === props.draftId).slice(0, 1) : rows.value,
);
let failures = 0,
  timer: number,
  closed = false,
  seq = 0;
const auditing=ref(false);
async function audit(j:Progress) {
  if(busy.value)return;
  busy.value=true;
  auditing.value=true;
  ++seq;
  window.clearTimeout(timer);
  const request=async(action:string,token?:string)=>{
    const res=await fetch("/api/publications",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({id:j.id,action,token}),signal:AbortSignal.timeout(185000)});
    const data=await res.json();
    if(!res.ok)throw Error(data.message);
    return data;
  };
  try{
    const p=await request("preview");
    if(closed)return;
    const message=j.title+" · PR #"+j.pr+"\n"+p.message+"\nHEAD "+p.head+"\nMerge "+p.merge+"\nmain "+p.main+"\n";
    if(confirm(message+(p.live
      ?"Содержимое и Live совпадают. Отметить опубликованным и приостановить очередь?"
      :"Слияние подтверждено, Live не подтверждён. Завершить отслеживание без отметки публикации? Черновик останется заблокирован, очередь остановится. Для повторной сверки нажмите «Отмена»."))){
      if(!p.live && !confirm("Завершить отслеживание без Live окончательно? Отменить это действие в приложении нельзя."))return;
      await request(p.live?"apply":"archive",p.token);
      window.dispatchEvent(new Event("publication"));
    }
  } catch(e) { if(!closed) alert(e instanceof Error?e.message:"Повторите сверку."); }
  finally { auditing.value=false; busy.value=false; if(!closed)void refresh(); }
}
async function refresh(action = "list", id?: string) {
  if(action==="resumeQueue"&&!confirm("Возобновить обработку очереди? Первый выпуск может быть отправлен."))return;
  if (busy.value) return;
  const token = ++seq;
  window.clearTimeout(timer);
  busy.value = action !== "list";
  try {
    const res = await fetch("/api/publications", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, id }),
      signal: AbortSignal.timeout(action === "list" ? 8000 : 20000),
    });
    const data = await res.json();
    if (token !== seq) return;
    if (!res.ok) {
      error.value = data.message;
      return;
    }
    rows.value = data;
    observeQueue(rows.value);
    error.value = "";
    failures = 0;
    if (action !== "list") window.dispatchEvent(new Event("publication"));
  } catch {
    failures++;
    error.value = "Нет связи с очередью выпусков.";
  } finally {
    if (token === seq) {
      busy.value = false;
      if (!closed && action !== "list" && error.value)
        timer = window.setTimeout(() => refresh(), 1000);
      else if (!closed && failures < 5 && rows.value.some((j) => active(j)))
        timer = window.setTimeout(() => refresh(), 3000);
    }
  }
}
function active(j: Progress) {
  return !["failed", "live", "cancelled", "review","archived"].includes(j.stage);
}
const operations = {push:"отправку ветки", create:"создание PR", branch:"состояние ветки и PR"};
const search = (branch: string) =>
  "https://github.com/" + repository + "/pulls?q=" + encodeURIComponent("is:pr head:" + branch);
function resolveAbsence(j: Progress) {
  if (!j.recovery || !canResolve(j.recovery,j.pr) || busy.value) return;
  if (confirm("Я проверил на GitHub открытые, закрытые и слитые PR ветки " + j.branch +
    ". PR нет. Если повторная сверка это подтвердит, завершить отмену и освободить очередь? " +
    "Ветка может остаться публичной. Поздний PR не будет отслеживаться."))
    void refresh("resolve",j.id);
}
function listen() {
  if (!busy.value) refresh();
}
onMounted(() => {
  listen();
  window.addEventListener("publication", listen);
  window.addEventListener("focus", listen);
});
onUnmounted(() => {
  closed = true;
  window.clearTimeout(timer);
  window.removeEventListener("publication", listen);
  window.removeEventListener("focus", listen);
});
async function copy(url: string) {
  try {
    await navigator.clipboard.writeText(url);
    copied.value = url;
  } catch {
    error.value = "Разрешите доступ к буферу обмена или скопируйте адрес ссылки.";
  }
}
</script>
<template>
  <div v-if="error || shown.length" class="publications">
    <p v-if="auditing" role="status">Сверяем PR, каталог и файлы на сайте…</p>
    <p v-if="error" role="alert">{{ error }} <button class="link" @click="listen">Обновить</button></p>
    <article v-for="j in shown" :key="j.id">
      <div>
        <b>{{ j.title }}</b> · {{ j.orientation==='desktop' ? "Desktop" : "Mobile" }} · {{ j.mode === "auto" ? "Запрошено автослияние" : "Ручное слияние" }}
      </div>
      <strong role="status">
        {{ j.position ? "№ " + j.position + " · " : "" }}{{ j.needsConsent && !j.blocker ? "Нужно подтверждение" : stages[j.stage] }}
      </strong>
      <template v-if="j.paused && j.position===1">
        <b>Очередь на паузе</b>
        <button class="btn sm" :disabled="busy" @click="refresh('resumeQueue',j.id)">Возобновить очередь</button>
      </template>
      <button v-if="j.position && j.pr && j.exposed && !j.needsConsent" class="link" :disabled="busy"
        @click="audit(j)">Сверить публикацию с сайтом</button>
      <template v-if="j.blocker">
        <span>Ждёт {{j.blocker.orientation==='desktop' ? 'Desktop' : 'Mobile'}} «{{ j.blocker.title }}» · {{ j.blocker.needsConsent ? "Нужно подтверждение" : stages[j.blocker.stage] }}
          {{ j.blocker.resume && j.blocker.stage === 'failed' ? "· " + stages[j.blocker.resume] : "" }}
        </span>
        <a v-if="j.blocker.pr" :href="pullRequestUrl(j.blocker.pr)" target="_blank" rel="noreferrer">
          PR #{{ j.blocker.pr }} ↗
        </a>
        <button v-if="j.blocker.stage === 'failed'" class="link" :disabled="busy" @click="refresh('retry', j.blocker.id)">
          Повторить проверку «{{ j.blocker.title }}»
        </button>
        <button v-else-if="j.blocker.needsConsent" class="link" @click="$emit('renew', j.blocker.draftId)">
          Сравнить «{{ j.blocker.title }}»
        </button>
        <button v-else-if="j.blocker.stage === 'review' || j.blocker.stage === 'reconciling'" class="link" @click="$emit('open', j.blocker.draftId)">
          Открыть «{{ j.blocker.title }}»
        </button>
        <span v-else-if="j.blocker.stage === 'waiting'">Объедините PR вручную после проверки.</span>
        <span v-else>После Live проверим main.</span>
      </template>
      <template v-if="j.recovery && !j.blocker">
        <span>{{ j.recovery.cancelling ? "Отмена не завершена." : "Отправка приостановлена." }}
          Проверяем {{ operations[j.recovery.operation] }}. Место сохранено.</span>
        <a v-if="!j.pr && j.branch" :href="search(j.branch)" target="_blank" rel="noreferrer">Проверить PR ветки ↗</a>
        <button v-if="j.recovery.paused" class="btn sm" :disabled="busy" @click="refresh('verify',j.id)">
          Повторить сверку
        </button>
        <button v-if="canResolve(j.recovery,j.pr)" class="link" :disabled="busy" @click="resolveAbsence(j)">
          Я проверил, PR нет…
        </button>
      </template>
      <span v-if="j.stage === 'failed' && j.resume">{{ stages[j.resume] }}</span>
      <button v-if="j.needsConsent && !j.blocker" class="btn sm" @click="$emit('renew', j.draftId)">
        Сравнить и подтвердить
      </button>
      <span v-if="j.ci">{{ j.ci }}</span><span v-if="j.deployment">{{ j.deployment }}</span>
      <span v-if="j.message" class="warn">{{ j.message }}</span>
      <a
        v-if="j.pr"
        :data-operation="j.id"
        :data-draft="j.draftId"
        :href="pullRequestUrl(j.pr)"
        target="_blank"
        rel="noreferrer"
        >Открыть PR #{{ j.pr }} ↗</a
      >
      <button v-if="j.stage === 'failed'" class="btn sm" :disabled="busy" @click="refresh('retry', j.id)">
        Повторить проверку
      </button>
      <button
        v-if="!j.merged && !j.recovery?.cancelling && (active(j) || j.stage === 'failed' || j.needsConsent || j.reconcile)"
        class="btn sm"
        :disabled="busy"
        @click="refresh('cancel', j.id)"
      >
        {{ j.reconcile ? "Проверить закрытие или слияние" : j.exposed ? "Остановить автоматизацию" : "Отменить" }}
      </button>
      <button
        v-if="!j.reconcile && !active(j) && j.stage !== 'failed' && j.stage !== 'live' && j.stage !== 'archived'"
        class="link"
        @click="$emit('open', j.draftId)"
      >
        В редактор
      </button>
      <template v-if="j.stage === 'live'">
        <div v-for="(url, i) in j.links" :key="url">
          <a :href="url" target="_blank" rel="noreferrer">{{ i ? "Работа " + i : "Коллекция" }} ↗</a>
          <button class="link" @click="copy(url)">{{ copied === url ? "Скопировано" : "Копировать" }}</button>
        </div>
      </template>
    </article>
  </div>
</template>
<style scoped>
.publications {
  max-height: 32vh;
  overflow: auto;
  flex: none;
}
article {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  padding: 14px 20px;
  background: var(--bg);
  border: 1px solid var(--line);
  border-radius: 14px;
  font-size: 14px;
  overflow-wrap: anywhere;
}
strong,
a {
  color: var(--accent-2);
}
span {
  color: var(--text-2);
}
a {
  margin-right: 8px;
}
</style>
