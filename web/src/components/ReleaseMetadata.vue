<script setup lang="ts">
import { computed,ref,watch } from "vue";
import type { DraftView } from "../../../src/releaseDraft";
import { choices,effective,origin,releaseFields,workFields,previewEdge,chunkSize,type Point,type Value } from "../../../src/releaseMetadata";
import Thumb from "./Thumb.vue";
import { confirmedSelection,manualValue,type VisionSelection } from "../releasePreparation";

const props=defineProps<{view:DraftView}>();
const emit=defineEmits<{edit:[action:string,fields:object]}>();
const d=computed(()=>props.view.draft);
const m=computed(()=>d.value.metadata!);
const catalog=computed(()=>m.value.contract?.catalog);
const frame=ref(d.value.picks[0].frame);
const work=computed(()=>m.value.works[frame.value]);
const file=(n:number)=>props.view.options.find(o=>o.frame===n && d.value.picks.some(p=>p.frame===n && p.variant===o.variant))!;
const aspect=ref<"portrait"|"landscape">("portrait");
const point=computed(()=>effective(work.value.fields[aspect.value]) as Point);
const labels:Record<string,string>={title:"Название",description:"Описание",theme:"Тема",alt:"Alt-текст",tags:"Теги",palette:"Палитра",light:"Свет",hair:"Волосы",portrait:"Портрет",landscape:"Альбом"};
const states={local:"Локальный анализ готов",partial:"Заполнено частично",review:"Нужна проверка",complete:"Анализ завершён"};
const sources={manual:"Вручную",vision:"Vision",local:"Локально"};
const consent=ref<VisionSelection>();
const sensitive=computed(()=>d.value.privacy!=="public");
const agreed=ref(false);
const selected=computed(()=>d.value.picks.filter(p=>!consent.value?.target || p.frame===consent.value.target));
const send=()=>{
  const command=confirmedSelection(consent.value,d.value.privacy,agreed.value);
  if (!command) return;
  emit("edit","vision",command);
  consent.value=undefined;
};
function ask(target=0,field="",refresh=true) {
  agreed.value=false;
  consent.value={target,field,refresh};
}
if(catalog.value && m.value.state==="local") ask(0,"",false);
const editing=ref<{target:number;field:string}>();
const input=ref("");
const format=(v?:Value)=>Array.isArray(v)?v.join(", "):v??"";
function start(target:number,field:string,v?:Value) {
  editing.value={target,field};
  input.value=format(v);
}
function change(target:number,field:string,operation:string,value:Value|null=null) {
  emit("edit","metadata",{target,field,operation,value});
}
function save(target:number,field:string) {
  change(target,field,"set",manualValue(field,input.value));
}
watch(()=>d.value.revision,()=>{editing.value=undefined;});
const sections=computed(()=>[
  {name:"Выпуск",target:0,keys:releaseFields,fields:m.value.fields},
  {name:"Сцена "+frame.value,target:frame.value,keys:workFields,fields:work.value.fields},
]);
</script>
<template>
  <div class="metadata">
    <div v-if="consent" class="consent">
      <h3>Передать изображения в OpenAI через Codex Vision?</h3>
      <p>Выбрано {{ selected.length }} · JPEG до {{ previewEdge }} пикселей по длинной стороне. Только уменьшенные копии без встроенных данных, заказов, промптов и оценок.</p>
      <p v-if="selected.length>chunkSize">Серия будет разделена на группы до {{ chunkSize-1 }} кадров. В первый запрос войдёт также общий лист выбранных миниатюр.</p>
      <p v-if="consent.field">Обновить только поле «{{ labels[consent.field] }}». Ручные значения сохранятся.</p>
      <div class="strip">
        <div v-for="p in selected" :key="p.frame" class="thumb">
          <Thumb :id="d.collectionId" :file="file(p.frame).image" :stamp="file(p.frame).stamp" />
          <span>{{ p.frame }} · В{{ p.variant }}</span>
        </div>
      </div>
      <label v-if="sensitive"><input type="checkbox" v-model="agreed" /> Подтверждаю отправку выбранных кадров {{ d.privacy==="private" ? "приватной коллекции" : "коллекции неизвестного происхождения" }} в OpenAI</label>
      <div class="row">
        <button class="btn primary" :disabled="sensitive && !agreed" @click="send">Передать в Vision</button>
        <button class="btn" @click="consent=undefined">Заполнить вручную</button>
      </div>
      <small>Это подготовка локального черновика. Публикации не будет.</small>
    </div>
    <template v-else>
      <div class="overview">
        <div class="strip">
          <button v-for="p in d.picks" :key="p.frame" class="thumb" :aria-pressed="frame===p.frame" :disabled="!!editing" @click="frame=p.frame">
            <Thumb :id="d.collectionId" :file="file(p.frame).image" :stamp="file(p.frame).stamp" />
            <span>{{ p.frame }}{{ d.cover===p.frame?" · Обложка":"" }}</span>
          </button>
        </div>
        <div class="photo" :style="{aspectRatio:work.width+'/'+work.height,width:'min(100%, '+(39*work.width/work.height)+'vh)'}">
          <Thumb :id="d.collectionId" :file="file(frame).image" :stamp="file(frame).stamp" />
          <i v-if="point" :style="{left:point[0]*100+'%',top:point[1]*100+'%'}"/>
        </div>
        <div class="row">
          <button class="btn sm" :aria-pressed="aspect==='portrait'" @click="aspect='portrait'">Портрет</button>
          <button class="btn sm" :aria-pressed="aspect==='landscape'" @click="aspect='landscape'">Альбом</button>
          <small>{{ work.width }} × {{ work.height }} · {{ work.ratio.toFixed(2) }}</small>
        </div>
        <div class="row">
          <span v-for="color in [...work.dominant,...work.accents]" :key="color" class="swatch" :title="color" :style="{background:color}"/>
          <small>Цвета кадра</small>
        </div>
        <p v-if="work.warnings.length" class="note warn">{{ work.warnings.join(" · ") }}</p>
        <button v-if="catalog" class="link" :disabled="!!editing" @click="ask(frame)">Повторить анализ сцены {{ frame }}</button>
      </div>
      <div class="fields">
        <div class="row">
          <h3>{{ states[m.state] }}</h3>
          <button v-if="catalog" class="btn sm" :disabled="!!editing" @click="ask(0,'',false)">Анализ Vision</button>
          <button v-if="catalog && m.state!=='local'" class="link" :disabled="!!editing" @click="ask()">Повторить заново</button>
        </div>
        <p v-if="!catalog" class="note warn">Нет проверенного каталога. Заполните поля вручную и проверьте подключение к сайту перед публикацией.</p>
        <p v-if="m.error" role="alert" class="note warn">{{ m.error }}</p>
        <div v-if="m.recommended" class="row">
          <small>Обложка Vision · сцена {{ m.recommended }}</small>
          <button v-if="m.recommended!==d.cover" class="link" :disabled="!!editing" @click="emit('edit','cover',{frame:m.recommended})">Применить обложку</button>
        </div>
        <div v-for="s in sections" :key="s.target">
          <h4>{{ s.name }}</h4>
          <div v-for="key in s.keys" :key="key" class="line">
            <small>{{ labels[key] }}</small>
            <form v-if="editing?.target===s.target && editing.field===key" @submit.prevent="save(s.target,key)">
              <select v-if="choices(catalog,key) && !['tags','palette'].includes(key)" v-model="input" :aria-label="labels[key]">
                <option v-for="v in choices(catalog,key)" :key="v">{{ v }}</option>
              </select>
              <textarea v-else v-model="input" class="input" rows="2" :aria-label="labels[key]" />
              <small v-if="['tags','palette'].includes(key)">Через запятую · {{ choices(catalog,key)?.join(', ') || 'на английском' }}</small>
              <small v-else-if="['portrait','landscape'].includes(key)">X, Y от 0 до 1 · например 0.48, 0.31</small>
              <small v-else>Английский текст · до 300 знаков</small>
              <div class="row">
                <button class="btn primary sm">Сохранить</button>
                <button class="link" type="button" @click="editing=undefined">Отмена</button>
              </div>
            </form>
            <div v-else>
              <button class="value" :disabled="!!editing" :aria-label="'Изменить · '+s.name+' · '+labels[key]" @click="start(s.target,key,effective(s.fields[key]))">{{ format(effective(s.fields[key])) || "Заполнить" }}</button>
              <div v-if="s.fields[key]?.vision !== undefined" class="row suggestion">
                <small v-if="s.fields[key]?.manual!==undefined">Vision · {{ format(s.fields[key].vision) }}</small>
                <button class="link" :disabled="!!editing" @click="change(s.target,key,'accept')">{{ s.fields[key]?.manual!==undefined ? "Заменить ручное значение" : "Принять" }}</button>
                <button class="link" :disabled="!!editing" @click="change(s.target,key,'reject')">Отклонить</button>
              </div>
            </div>
            <div>
              <small v-if="effective(s.fields[key])">{{ sources[origin(s.fields[key])] }}</small>
              <button v-if="catalog && key!=='palette'" class="link" :disabled="!!editing" @click="ask(s.target,key)">Обновить</button>
            </div>
          </div>
        </div>
        <details><summary>Об анализе</summary>
          <p>Схема {{ m.schema }} · {{ m.contract ? 'Studio v1 · '+m.contract.sha.slice(0,7) : 'без каталога' }}</p>
          <p>{{ new Date(m.stats.at).toLocaleString('ru-RU') }} · {{ (m.stats.ms/1000).toFixed(1) }} с · запросов {{ m.stats.requests }} · токенов {{ m.stats.tokens ?? '—' }} {{ m.stats.cached ? '· кэш' : '' }}</p>
        </details>
      </div>
    </template>
  </div>
</template>
<style scoped>
.metadata { display:grid; grid-template-columns: minmax(0,42%) minmax(0,1fr); min-height:0; flex:1; }
.overview,.fields,.consent { overflow:auto; padding:24px; }
.overview { background:var(--bg); text-align:center }
.consent { grid-column:1/-1; margin:auto; max-width:790px; max-height:100%; line-height:1.55 }
.consent h3 { font-size:23px }
.consent>*+*, .overview>*+*, .fields>*+* { margin-top:16px }
.consent label,small { display:block }
.row,.strip { display:flex; gap:10px; align-items:center; flex-wrap:wrap }
.strip { overflow:auto; flex-wrap:nowrap; padding-bottom:6px }
.overview .row { justify-content:center }
.thumb { height:104px; width:80px; position:relative; flex:none; background:#0b0c13; border-radius:9px; overflow:hidden; padding:0; border:2px solid transparent }
.thumb span { position:absolute; bottom:0; left:0; right:0; font-size:11px; background:#0b0c13cf; color:white; text-align:center; padding:4px 0 }
[aria-pressed=true] { border-color:var(--accent); color:var(--accent-2) }
.photo { margin-inline:auto; position:relative }
.photo i { position:absolute; width:18px; height:18px; transform:translate(-50%,-50%); border:3px solid white; box-shadow:0 0 0 2px #191225,0 0 0 7px #7963ff99; border-radius:50%; background:var(--accent) }
.swatch { width:27px; height:27px; border-radius:50%; border:1px solid #ffffff40 }
.line { display:grid; grid-template-columns:92px 1fr 86px; gap:10px; padding:12px 0; border-bottom:1px solid var(--line); align-items:start }
.value { text-align:left; color:var(--text); background:var(--panel-2); padding:9px 12px; border:0; border-radius:8px; width:100%; overflow-wrap:anywhere; line-height:1.45 }
.value:hover { background:var(--panel-3) }
small,summary,details { font-size:13px; color:var(--text-2); line-height:1.55 }
h4 { color:var(--accent-2) }
.suggestion,form .row { margin-top:8px }
textarea,select { width:100% }
summary { cursor:pointer }
@media(max-width:900px){.metadata{display:block;overflow:auto}.line{grid-template-columns:76px 1fr 80px}}
</style>
