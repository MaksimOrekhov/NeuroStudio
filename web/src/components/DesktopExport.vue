<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref } from "vue";
import { formats, type Format, type Prepared } from "../../../src/desktopExport";
import { thumbUrl, type Collection } from "../api";
import DesktopCompare from "./DesktopCompare.vue";

const props = defineProps<{ c: Collection }>();
const dialog = ref<HTMLDialogElement>();
const hd = ref(true), original = ref(true), uhd = ref(false);
type Method = "ai" | "classic" | "off";
type Row = { frame:number; file:string; enabled:boolean; method:Method; options:{file:string; variant:number}[] };
const rows = ref<Row[]>([]);
const ready = reactive<Record<string,Partial<Record<Format, Prepared>>>>({});
const busy = ref(false), message = ref(""), completed = ref(0), total = ref(0);
const comparing = ref<Row>();
let controller: AbortController | undefined;
const endpoint = computed(() => "/api/collections/"+encodeURIComponent(props.c.id)+"/desktop");

function open() {
  const groups = new Map<number,Row>();
  for (const f of props.c.frames) {
    if (!f.image) continue;
    const previous = rows.value.find(r => r.frame===f.frame);
    if (!groups.has(f.frame)) groups.set(f.frame, {
      frame:f.frame, file:f.image, enabled:previous?.enabled ?? true, method:previous?.method ?? "ai", options:[]
    });
    const row = groups.get(f.frame)!;
    row.options.push({file:f.image,variant:f.variant});
    if (previous ? previous.file===f.image : props.c.selections[f.frame]===f.variant) row.file=f.image;
  }
  rows.value = [...groups.values()];
  comparing.value=undefined;
  dialog.value?.showModal();
}
function selected(r: Row): Format[] {
  const keys: Format[] = [];
  if (hd.value) keys.push("fullHd");
  if (original.value) keys.push("qhd");
  if (uhd.value && r.method!=="off") keys.push(r.method);
  return keys;
}
const tasks = computed(() => rows.value.filter(r=>r.enabled).flatMap(r=>selected(r).map(kind=>({r,kind}))));
function link(refs: string[], zip=false) {
  return endpoint.value+"?refs="+encodeURIComponent(refs.join(","))+(zip?"&zip=1":"");
}
const archive = computed(() => {
  const refs = tasks.value.map(({r,kind})=>ready[r.file]?.[kind]?.ref);
  return refs.length && refs.every(Boolean) ? link(refs as string[],true) : "";
});
function urls(row: Row) {
  const result: Partial<Record<Format,string>> = {};
  for (const [k,v] of Object.entries(ready[row.file] ?? {})) if (v) result[k as Format]=link([v.ref]);
  return result;
}
function stop() { controller?.abort(); }
onBeforeUnmount(stop);

async function prepare(row?: Row) {
  if (busy.value) return;
  const list = row ? (["qhd","classic","ai"] as const).map(kind=>({r:row,kind})) : tasks.value;
  const ctrl = controller = new AbortController();
  completed.value=0;
  total.value=list.length;
  busy.value=true;
  let cached=0;
  try {
    for (const {r,kind} of list) {
      const file=r.file;
      message.value="Кадр "+r.frame+" · "+formats[kind].label;
      const outputs = ready[file] ??= {};
      delete outputs[kind];
      const res = await fetch(endpoint.value, {method:"POST",headers:{"Content-Type":"application/json"},
        body: JSON.stringify({file,kind}), signal:ctrl.signal});
      const result = await res.json();
      if (!res.ok) throw new Error(result.error || "Не удалось подготовить файл.");
      const source = result.media.sourceSha256 ?? result.media.sha256;
      if (Object.values(outputs).some(v => v && (v.media.sourceSha256 ?? v.media.sha256)!==source)) {
        ready[file]={};
        throw new Error("Оригинал изменился. Повторите подготовку.");
      }
      ready[file][kind]=result;
      if (result.cached) cached++;
      completed.value++;
    }
    message.value="Готово: "+completed.value+" · из кеша: "+cached;
  } catch(e) {
    message.value=ctrl.signal.aborted ? "Отменено. Готовые файлы сохранены." :
      message.value+" — "+(e as Error).message+" Повторите или выберите Classic либо «Без 4K».";
  } finally {
    busy.value=false;
    controller=undefined;
    if (row && ready[row.file]?.qhd && (ready[row.file]?.ai || ready[row.file]?.classic)) comparing.value=row;
  }
}
</script>

<template>
  <button class="btn sm" @click="open">Экспорт Desktop</button>
  <Teleport to="body">
    <dialog ref="dialog" class="desktop-export" aria-label="Экспорт Desktop" @close="stop">
      <header><strong>Экспорт Desktop</strong>
        <button v-if="comparing" @click="comparing=undefined">К файлам</button>
        <button aria-label="Закрыть" @click="dialog?.close()">✕</button>
      </header>
      <template v-if="comparing">
        <DesktopCompare :urls="urls(comparing)" />
        <label>Кадр {{ comparing.frame }} · экспорт
          <select v-model="comparing.method" @change="uhd=true">
            <option value="off">Без 4K</option><option value="ai">AI Enhanced</option><option value="classic">Classic</option>
          </select>
        </label>
      </template>
      <template v-else>
        <fieldset :disabled="busy">
          <div class="sizes">
            <label><input type="checkbox" v-model="hd"> Full HD · 1920×1080</label>
            <label><input type="checkbox" v-model="original"> QHD · 2560×1440 · оригинал</label>
            <label><input type="checkbox" v-model="uhd"> 4K · 3840×2160 · апскейл</label>
          </div>
          <p>Full HD — уменьшение Lanczos3. QHD сохраняется без изменений.</p>
          <p v-if="uhd">AI Enhanced — RealESRGAN ×4 и уменьшение Lanczos3. Classic — прямой Lanczos3. «Сравнить» подготовит оба метода локально.</p>
          <div v-for="r in rows" :key="r.frame" class="work">
            <label><input type="checkbox" v-model="r.enabled"><img :src="thumbUrl(c.id,r.file)" alt=""> Кадр {{ r.frame }}</label>
            <select v-if="r.options.length>1" v-model="r.file" :aria-label="'Вариант кадра '+r.frame">
              <option v-for="v in r.options" :key="v.file" :value="v.file">Вариант {{ v.variant }}</option>
            </select>
            <template v-if="uhd">
              <select v-model="r.method" :aria-label="'Метод кадра '+r.frame">
                <option value="ai">AI Enhanced</option><option value="classic">Classic</option><option value="off">Без 4K</option>
              </select>
              <button @click="prepare(r)">Сравнить</button>
            </template>
            <div class="files" v-if="r.enabled">
              <template v-for="k in selected(r)" :key="k">
                <a v-if="ready[r.file]?.[k]" :href="urls(r)[k]" download :title="ready[r.file][k]!.media.bytes+' байт'">
                  ↓ {{ formats[k].label }} · {{ (ready[r.file][k]!.media.bytes/1048576).toFixed(2) }} МиБ
                </a>
              </template>
            </div>
          </div>
        </fieldset>
        <footer>
          <button v-if="busy" @click="stop">Отменить</button>
          <button v-else class="primary" :disabled="!tasks.length" @click="prepare()">Подготовить · {{ tasks.length }}</button>
          <progress v-if="busy" :max="total" :value="completed"></progress>
          <a v-if="archive && !busy" :href="archive" download>↓ Скачать ZIP · {{ tasks.length }}</a>
        </footer>
      </template>
      <p role="status">{{ message }}</p>
    </dialog>
  </Teleport>
</template>

<style scoped>
dialog{width:min(1220px,94vw);max-height:92vh;box-sizing:border-box;background:#191a23;color:#f1effb;border:1px solid #393a49;border-radius:20px;padding:24px;font-size:15px}
dialog::backdrop{background:#080912cd}
header,footer,.work,.sizes,.files,label{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
strong{font-size:21px;margin-right:auto}
fieldset{border:0;padding:0;margin:20px 0}
.sizes{gap:24px}.work{border-top:1px solid #343543;padding:12px 0}
.desktop-export select{width:auto}
.desktop-export p{margin:10px 0}
.files{row-gap:6px}
@media(max-width:1180px){.work,.files,label{gap:8px}.files{font-size:13px}}
img{width:88px;aspect-ratio:16/9;object-fit:cover;border-radius:6px}
button,select{background:#292a37;border:1px solid #424354;color:inherit;padding:9px 13px;border-radius:9px;cursor:pointer}
.primary{background:#b4a2ff;color:#181229;font-weight:600}
button:disabled{opacity:.55}input{accent-color:#b4a2ff}
a{color:#c4b8ff;text-decoration:none}a:hover{text-decoration:underline}
p,.files{font-size:14px;color:#bab9cb}.files{margin-left:auto}p:last-child{margin-bottom:0}
</style>
