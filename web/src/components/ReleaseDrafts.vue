<script setup lang="ts">
import { refreshPublishing } from "../publishingConnection";
import { computed, ref, nextTick, watch, onBeforeUnmount } from "vue";
import type { DraftSummary, DraftView } from "../../../src/releaseDraft";
import { app } from "../store";
import { titleOf } from "../lib";
import Thumb from "./Thumb.vue";
import PilotTimer from "./PilotTimer.vue";
import { requestTime } from "../pilot";
import PublicationStatus from "./PublicationStatus.vue";
import ReleaseCheck from "./ReleaseCheck.vue";
import ReleaseMetadata from "./ReleaseMetadata.vue";

const props = defineProps<{ collectionId?: string }>();
const dialog = ref<HTMLDialogElement>();
const rows = ref<DraftSummary[]>([]);
const view = ref<DraftView>();
const draft = computed(() => view.value?.draft);
const busy = ref(false);
const editing=ref(false);
const previousReview=ref<string>();
const stage = ref("");
const checking=computed(()=>stage.value==="review" || stage.value==="resume");
const canEdit=computed(()=>!busy.value && !conflict.value);
const expiryMessage="Срок предпросмотра истёк. Повторите подготовку.";
function expire(){
  if(!view.value?.review)return;
  dismiss();
  error.value=expiryMessage;
}
watch(()=>view.value?.review, (review,_,cleanup)=>{
  if(!review)return;
  const left=Date.parse(review.preview.expiresAt)-Date.now();
  const timer=setTimeout(()=>{if(view.value?.review===review)expire();},Math.max(0,left));
  cleanup(()=>clearTimeout(timer));
});
onBeforeUnmount(()=>{controller?.abort();dismiss();});
function back(){
  if(view.value?.review){
    previousReview.value=view.value.review.reviewId;
    delete view.value.review;
  }else preparing.value=false;
}
function dismiss(){
  if(view.value && (view.value.review || previousReview.value) && draft.value){
    previousReview.value=undefined;
    const {draftId,revision}=draft.value;
    delete view.value.review;
    void fetch("/api/drafts",{method:"POST",keepalive:true,headers:{"Content-Type":"application/json"},
      body:JSON.stringify({action:"dismiss",draftId,revision})}).catch(()=>{});
  }
}
const preparing = ref(false);
function replaceFrame(frame:number){
  if(!canEdit.value || editing.value)return;
  preparing.value=false;
  nextTick(()=>dialog.value?.querySelector<HTMLElement>('[data-scene="'+frame+'"] .shot')?.focus());
}
let controller:AbortController | undefined;
const error = ref("");
const conflict = ref(false);
const reasons = { missing:"Файл отсутствует или недоступен.", damaged:"Изображение повреждено.", unavailable:"Файл не удалось прочитать." };
const groups = computed(() => {
  const map = new Map<number,DraftView["options"]>();
  for (const option of view.value?.options ?? []) {
    if (!map.has(option.frame)) map.set(option.frame,[]);
    map.get(option.frame)!.push(option);
  }
  return [...map];
});
function title(id: string) {
  const c = app.collections.find(c => c.id === id);
  return c ? titleOf(c) : id;
}
const chosen = (frame: number) => draft.value?.picks.find(p => p.frame === frame)?.variant;
const photo = (frame: number) => view.value?.options.find(o => o.frame === frame && o.variant === chosen(frame));

async function request(action: string, fields: object = {}) {
  const res = await fetch("/api/drafts", { method:"POST", headers:{ "Content-Type":"application/json" },
    signal:controller?.signal, body:JSON.stringify({ action,...fields }) });
  const result = await res.json();
  controller?.signal.throwIfAborted();
  if (!res.ok) {
    conflict.value = res.status === 409 && !["resume","approve"].includes(action);
    throw new Error(result.message || "Не удалось выполнить действие.");
  }
  return result;
}

async function run(action: string, fields: object = {}) {
  if (busy.value) return;
  if(action==="dismiss"){back();return;}
  if(action==="review" && previousReview.value){
    fields={...fields,reviewId:previousReview.value};
    previousReview.value=undefined;
    action="resume";
  }else if(previousReview.value) dismiss();
  if (["list","open","create","delete","duplicate"].includes(action)) preparing.value=false;
  const record=requestTime(action,fields);
  stage.value=action==="fill"?"vision":action;
  controller=new AbortController();
  if (!dialog.value?.open) {
    rows.value = [];
    view.value = undefined;
    dialog.value?.showModal();
  }
  busy.value = true;
  error.value = "";
  conflict.value = false;
  try {
    if (action === "delete") await request(action,fields);
    if (action === "list" || action === "delete") {
      view.value = undefined;
      rows.value = await request("list");
    } else {
      const next = await request(action,fields);
      if(next.review && !(Date.parse(next.review.preview.expiresAt)>Date.now()))throw new Error(expiryMessage);
      view.value = next;
      if (["create","open","duplicate"].includes(action) && next.draft.status==="draft" && !next.draft.approval) {
        stage.value="local";
        const {draftId,revision}=next.draft;
        view.value=await request("local",{draftId,revision});
        preparing.value=true;
      }
      if(action==="publish")window.dispatchEvent(new Event("publication"));
      if(action==="local" || (action==="open" && view.value?.draft.approval)) preparing.value=true;
      if(view.value?.draft.status!=="draft") preparing.value=false;
    }
    record(true,view.value?.review?.bytes,view.value?.publicationId);
  } catch (e) {
    record(false);
    if((action==="approve"||action==="publish") && view.value)delete view.value.review;
    error.value = controller.signal.aborted ? "Операция отменена. Обновите черновик перед повтором." :
      e instanceof TypeError || e instanceof SyntaxError ? "Сервер недоступен. Повторите действие." : (e as Error).message;
  } finally { busy.value = false; stage.value=""; }
}

async function refresh(){
  if(!draft.value || busy.value || editing.value)return;
  dismiss();
  busy.value=true;
  controller=new AbortController();
  stage.value="refresh";
  try{await refreshPublishing("mobile",controller.signal)}
  catch(e){error.value=(e as Error).message;return}
  finally{busy.value=false;stage.value=""}
  conflict.value=false;
  await edit("local");
  if(!error.value && draft.value?.metadata)await edit("review");
}
function edit(action: string, fields: object = {}) {
  if (!draft.value || !canEdit.value || (editing.value && action!=="metadata")) return;
  if((action==="approve"||action==="publish") && !(Date.parse(view.value?.review?.preview.expiresAt??"")>Date.now())){expire();return;}
  const { draftId,revision } = draft.value;
  return run(action,{ draftId,revision,...fields });
}
function removeDraft({ draftId,revision }: DraftSummary | DraftView["draft"]) {
  if (confirm("Удалить этот черновик? Изображения и оценки останутся в коллекции.")) run("delete",{draftId,revision});
}
function toggle(frame: number, variant: number) {
  if (chosen(frame) === variant && !view.value?.problems[frame]) edit("remove",{frame});
  else edit("select",{frame,variant});
}
async function renew(draftId:string) {
  if(busy.value || editing.value)return;
  await run("open",{draftId});
  if(error.value || draft.value?.draftId!==draftId || draft.value.approval ||
      !draft.value.metadata || draft.value.status!=="draft" ||
      draft.value.picks.some(p=>!draft.value?.metadata?.works[p.frame]))return;
  preparing.value=true;
  await edit("review");
}
defineExpose({renew,open:(draftId:string)=>run("open",{draftId})})
</script>

<template>
  <button v-if="props.collectionId" class="btn sm" @click="run('create',{ collectionId:props.collectionId })">Создать выпуск</button>
  <button v-else class="btn sm" @click="run('list')">Черновики выпусков</button>
  <Teleport to="body">
    <dialog ref="dialog" class="release" :class="{ compact:!draft, studio:preparing }" @close="dismiss();editing=false" aria-labelledby="release-heading"
      @cancel="(busy || editing) && $event.preventDefault()">
      <header>
        <PilotTimer/>
        <div>
          <button v-if="preparing && !draft?.approval?.mode" class="link" :disabled="busy || editing" @click="back">← {{view?.review?'Редактор':'Выбор кадров'}}</button>
          <button v-else-if="draft" class="link" :disabled="busy" @click="run('list')">← Черновики выпусков</button>
          <h2 id="release-heading">{{ draft ? title(draft.collectionId) : "Черновики выпусков" }}</h2>
        </div>
        <span class="muted small" role="status">{{ stage==="resume" ? "Проверка актуальности предпросмотра…" : stage==="review" ? "Проверка сайта и сборка превью…" : stage==="vision" ? "Vision анализирует изображения…" : stage==="local" ? "Локальный анализ…" : busy ? "Сохраняем и проверяем…" : error ? "" : draft?.approval?.mode ? "Статус в Библиотеке" : draft ? "Сохранено локально" : "Только на этом компьютере" }}</span>
        <button v-if="stage==='vision'||stage==='local'||checking" class="btn sm" @click="controller?.abort()">Отменить операцию</button>
        <button class="btn sm" :disabled="busy || editing" @click="dialog?.close()">Закрыть</button>
      </header>
      <div v-if="error" class="note warn" role="alert">
        {{ error }}
        <button v-if="draft && /подключени|контракт|каталог сайта|main/i.test(error)" class="link" :disabled="busy || editing" @click="refresh">Обновить подключение и повторить</button>
        <button v-else-if="draft" class="link" @click="run('open',{ draftId:draft.draftId })">Перечитать черновик</button>
        <button v-else class="link" @click="run('list')">К списку</button>
      </div>
      <div v-if="!draft" class="list">
        <p v-if="!rows.length && !busy && !error" class="empty-state">Пока нет черновиков. Откройте готовую коллекцию и нажмите «Создать выпуск».</p>
        <div v-for="row in rows" :key="row.draftId" class="entry">
          <button class="open" :disabled="busy || row.broken" @click="run('open',{ draftId:row.draftId })">
            <b>{{ row.broken ? "Данные черновика повреждены" : title(row.collectionId) }}</b>
            <small v-if="!row.broken">{{ new Date(row.updatedAt).toLocaleString("ru-RU") }} · Выбрано {{ row.count }}</small>
            <small v-else>Восстановите резервную копию или создайте выпуск заново.</small>
            <small v-if="!row.broken && row.status === 'blocked'" class="warn">Проверьте исходники</small>
          </button>
          <button class="btn sm" :disabled="busy || row.locked" @click="removeDraft(row)">Удалить</button>
        </div>
      </div>
      <template v-else-if="draft.approval?.mode">
        <PublicationStatus @renew="renew" :draft-id="draft.draftId" @open="run('open',{draftId:$event})"/>
        <section><h3>{{draft.picks.length}} работ · Подтверждённая версия</h3>
        <p>Можно закрыть окно. Статус выпуска доступен в Библиотеке.</p>
        <div class="gallery"><div class="shot" v-for="p in draft.picks" :key="p.frame"><Thumb :id="draft.collectionId"
          :profile="p.premium?.profile" :sha256="p.sha256" :file="view?.options.find(o=>o.frame===p.frame&&o.variant===p.variant)?.image??''"/></div></div></section>
      </template>
      <template v-else-if="preparing && view && draft.metadata">
        <ReleaseCheck v-if="view.review" :view="view" :inert="busy || conflict" @edit="edit" />
        <ReleaseMetadata v-show="!view.review" :view="view" :editable="canEdit && !view.review"
          :inert="!!view.review || (busy && !checking) || conflict"
          @replace="replaceFrame" @editing="editing=$event" @edit="edit" />
      </template>
      <div v-else-if="view" class="editor" :inert="busy || conflict">
        <section>
          <h3>Варианты</h3>
          <p v-if="draft.privacy === 'unknown'" class="note info">Не удалось определить тип коллекции. Выберите кадры вручную</p>
          <p v-else-if="draft.privacy === 'private'" class="note info">Приватная коллекция. Выберите кадры вручную.</p>
          <p v-else class="muted small">По одному варианту на сцену. Повторный клик исключит кадр. Best не изменится.</p>
          <p v-if="!groups.length" class="empty-state">Нет доступных кадров. Проверьте папку исходной коллекции.</p>
          <div class="gallery">
            <div v-for="[frame,variants] in groups" :key="frame" class="scene" :data-scene="frame">
              <h4>Сцена {{ frame }}</h4>
              <div class="variants">
                <button v-for="v in variants" :key="v.variant" class="shot" :aria-pressed="chosen(frame) === v.variant"
                  :aria-label="'Сцена '+frame+', вариант '+v.variant" @click="toggle(frame,v.variant)">
                  <Thumb :id="draft.collectionId" :file="v.image" :stamp="v.stamp" :profile="v.profile" />
                  <span>{{ v.variant }}{{ v.best ? " · Best" : "" }}{{ v.profile==="invalid"?" · Проверьте версию":v.profile?" · "+v.profile:"" }}</span>
                  <i v-if="chosen(frame) === v.variant">{{ view.problems[frame] ? "!" : "✓" }}</i>
                </button>
              </div>
            </div>
          </div>
        </section>
        <aside>
          <h3>Выбрано · {{ draft.picks.length }}</h3>
          <div v-for="p in draft.pendingBest" :key="p.frame" class="note warn pending">
            <b>Сцена {{ p.frame }} · Best №{{ p.variant }}</b>
            <p>{{ reasons[p.reason] }} Выберите замену или исключите сцену.</p>
            <button class="link" @click="edit('remove',{frame:p.frame})">Исключить сцену</button>
          </div>
          <p v-if="Object.keys(view.problems).length" class="note warn">Выпуск заблокирован. Выберите замену или исключите проблемный кадр.</p>
          <p v-if="draft.status === 'empty'" class="empty-state">Нажмите на изображение, чтобы добавить его в выпуск.</p>
          <div v-for="(pick,index) in draft.picks" :key="pick.frame" class="pick">
            <div class="mini">
              <Thumb v-if="photo(pick.frame) && !view.problems[pick.frame]" :id="draft.collectionId" :file="photo(pick.frame)!.image"
                :stamp="photo(pick.frame)!.stamp" :profile="pick.premium?.profile" :sha256="pick.sha256"/>
              <span v-else>!</span>
            </div>
            <div class="pick-info">
              <b>{{ index+1 }}. Сцена {{ pick.frame }} · В{{ pick.variant }}</b>
              <p v-if="view.problems[pick.frame]" class="warn small">{{ view.problems[pick.frame] }}</p>
              <div class="controls">
                <button :disabled="!index" title="Выше" @click="edit('move',{frame:pick.frame,direction:-1})">↑</button>
                <button :disabled="index === draft.picks.length-1" title="Ниже" @click="edit('move',{frame:pick.frame,direction:1})">↓</button>
                <button :aria-pressed="draft.cover === pick.frame" :disabled="!!view.problems[pick.frame]" @click="edit('cover',{frame:pick.frame})">Обложка</button>
                <button title="Исключить" @click="edit('remove',{frame:pick.frame})">×</button>
              </div>
            </div>
          </div>
        </aside>
      </div>
      <footer v-if="draft && !preparing">
        <small>{{draft.approval?"Выпуск подтверждён":"Локальный черновик"}}</small>
        <button class="btn sm" :disabled="busy || conflict" @click="edit('duplicate')">Дублировать</button>
        <button class="btn sm" :disabled="busy || conflict" @click="removeDraft(draft)">Удалить</button>
        <button v-if="draft.approval" class="btn primary sm" :disabled="busy || conflict" @click="preparing=true">Вернуться в редактор</button>
        <button v-else class="btn primary sm" :disabled="busy || conflict || draft.status!=='draft'" @click="edit('local')">Подготовить выпуск</button>
      </footer>
    </dialog>
  </Teleport>
</template>

<style scoped>
:global(body:has(dialog.release[open])) { overflow:hidden }
.release { margin:auto; width:min(1440px,94vw); height:min(960px,91vh); padding:0; color:var(--text); background:var(--panel); border:1px solid var(--line-2); border-radius:20px; overflow:hidden }
.release.studio{width:97vw;height:95vh;max-width:2300px;max-height:97vh}
.release[open] { display:flex; flex-direction:column }
.release::backdrop { background:#06070cd6 }
.compact { width:min(720px,92vw); height:auto; max-height:80vh }
header,footer,.entry,.pick,.controls { display:flex; align-items:center; gap:12px }
header,footer { padding:18px 24px; flex-wrap:wrap }
header { border-bottom:1px solid var(--line) }
footer { border-top:1px solid var(--line) }
header div,footer small,.open { flex:1; min-width:0 }
h2 { font-size:21px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; margin-top:4px }
h3 { font-size:18px; margin-bottom:8px }
h4 { font-size:14px; margin:0 0 9px }
small { color:var(--muted); display:block; margin-top:5px }
.editor { display:grid; grid-template-columns:minmax(0,1fr) 348px; min-height:0; flex:1 }
section,aside,.list { overflow:auto; padding:22px 24px; overscroll-behavior:contain }
aside { background:var(--bg); border-left:1px solid var(--line) }
.gallery { display:flex; align-items:start; gap:24px; flex-wrap:wrap; margin-top:22px }
.scene { max-width:100% }
.variants { display:flex; flex-wrap:wrap; gap:9px }
.shot,.mini { position:relative; border-radius:10px; overflow:hidden; background:#0b0c13 }
.shot { width:clamp(124px,10.5vw,176px); aspect-ratio:2/3; border:2px solid transparent; padding:0 }
.shot:hover { border-color:var(--accent-2) }
.shot[aria-pressed=true] { border-color:var(--accent); box-shadow:0 0 0 1px var(--accent) }
.shot span,.shot i { position:absolute; border-radius:7px; color:white; font-style:normal }
.shot span { bottom:7px; left:7px; background:#0b0c13d9; padding:4px 8px; font-size:12px }
.shot i { top:7px; right:7px; background:var(--accent); width:24px; line-height:24px }
.pick,.entry { padding:14px 0; border-bottom:1px solid var(--line); font-size:14px }
.mini { width:58px; height:84px; flex:none; display:grid; place-items:center; color:var(--bad) }
.pick-info { flex:1 }
.controls { gap:5px; margin-top:9px }
.controls button { color:var(--text-2); background:var(--panel-2); border:0; border-radius:7px; padding:6px 10px; font-size:14px }
.controls button[aria-pressed=true] { color:#d5cdff; background:#382e65 }
.controls button:hover:not(:disabled), .open:hover { color:var(--accent-2) }
.controls button:disabled { opacity:.4 }
.open { background:none; border:0; color:var(--text); text-align:left; padding:6px; overflow-wrap:anywhere }
.empty-state { text-align:center; color:var(--muted); line-height:1.55; padding:34px 12px }
.warn { color:#ffca91 }
.pending { margin:12px 0; line-height:1.45 }
.pending p { margin:5px 0 8px }
@media(max-width:850px) { .editor { grid-template-columns:1fr; overflow:auto } section,aside { overflow:visible } }
</style>
