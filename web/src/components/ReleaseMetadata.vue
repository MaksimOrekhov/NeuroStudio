<script setup lang="ts">
import { computed,ref,watch,nextTick,onBeforeUnmount } from "vue";
import type { DraftView } from "../../../src/releaseDraft";
import {metadataIssues} from "../../../src/metadataIssues";
import { choices,effective,origin,pinned,type Field,releaseFields,applicableFields,previewEdge,chunkSize,type Value } from "../../../src/releaseMetadata";
import ReleaseThemes from "./ReleaseThemes.vue";
import ReleaseCanvas from "./ReleaseCanvas.vue";
import {imageUrl} from "../api";
import {premiumImageUrl} from "../preferred";
import {issues} from "../../../src/releaseReview";
import Thumb from "./Thumb.vue";
import { confirmedSelection,manualValue,type VisionSelection } from "../releasePreparation";

const props=defineProps<{view:DraftView;editable:boolean}>();
const emit=defineEmits<{edit:[action:string,fields:object];editing:[boolean];replace:[frame:number]}>();
const d=computed(()=>props.view.draft);
const m=computed(()=>d.value.metadata!);
const catalog=computed(()=>m.value.contract?.catalog);
const frame=ref(d.value.picks[0].frame);
const work=computed(()=>m.value.works[frame.value]);
const file=(n:number)=>props.view.options.find(o=>o.frame===n && d.value.picks.some(p=>p.frame===n && p.variant===o.variant))!;
const canvasUrl=computed(()=>{
  const pick=d.value.picks.find(p=>p.frame===frame.value)!;
  const option=file(frame.value);
  return pick.premium?premiumImageUrl(d.value.collectionId,option.image,pick.premium.profile,false,pick.sha256)
    :imageUrl(d.value.collectionId,option.image)+"?v="+option.stamp;
});
const compactWarnings=computed(()=>{
  const byMessage=new Map<string,string[]>();
  for(const warning of work.value.warnings){
    const [,ratio,text]=warning.match(/^(9:[\d.]+) · (.+)$/)??[];
    const key=text??warning;
    if(!byMessage.has(key)) byMessage.set(key,[]);
    if(ratio) byMessage.get(key)!.push(ratio);
  }
  return [...byMessage].map(([text,ratios])=>ratios.length?ratios.join(", ")+" · "+text:text);
});
const panel=ref(true);
const rail=ref(true);
const drag=ref(0);
const editing=ref<{target:number;field:string}>();
const adjusting=ref(false);
const locked=computed(()=>!props.editable || !!editing.value || adjusting.value);
function command(action:string,fields:object){
  if(!locked.value)emit("edit",action,fields);
}
function startDrag(e:DragEvent,id:number){
  if(locked.value){e.preventDefault();return;}
  drag.value=id;
  e.dataTransfer?.setData("text/plain",String(id));
}
function drop(e:DragEvent,id:number,index:number){
  const from=drag.value;
  drag.value=0;
  if(locked.value || !from || from===id)return;
  e.preventDefault();
  command("reorder",{frame:from,index});
}
function sort(e:KeyboardEvent,frame:number,i:number,direction:number){
  if(locked.value)return;
  e.preventDefault();
  if(d.value.picks[i+direction])command("move",{frame,direction});
}
const problems=computed(()=>issues(d.value));
const firstProblem=computed(()=>problems.value.find(p=>p.field));
const fieldsPanel=ref<HTMLElement>();
function jump(target:number,key:string){
  if(target)frame.value=target;
  panel.value=true;
  nextTick(()=>fieldsPanel.value?.querySelector<HTMLElement>('[data-key="'+target+key+'"]')?.focus());
}
const labels:Record<string,string>={date:"Дата",cover:"Обложка",title:"Название",description:"Описание",theme:"Тема",alt:"Alt-текст",tags:"Теги",palette:"Палитра",light:"Свет",hair:"Волосы",portrait:"Портрет",landscape:"Альбом"};
const states={local:"Локальный анализ готов",partial:"Заполнено частично",review:"Нужна проверка",complete:"Анализ завершён"};
const sources={manual:"Вручную",vision:"Vision",local:"Локально",unknown:"Источник неизвестен"};
const isCoverPinned=computed(()=>d.value.coverPinned??d.value.coverSource==="manual");
const groups=computed(()=>[
  {target:0,fields:m.value.fields,keys:releaseFields},
  ...d.value.picks.map(p=>({target:p.frame,fields:m.value.works[p.frame].fields,keys:applicableFields(d.value.contentMode)}))
]);
const all=computed(()=>groups.value.flatMap(g=>g.keys.map(key=>({target:g.target,key,field:g.fields[key]}))));
const filled=computed(()=>all.value.filter(x=>effective(x.field)?.length).length);
const pins=computed(()=>all.value.filter(x=>pinned(x.field)));
function available(target=0,empty=false){
  return all.value.some(x=>(!target || x.target===target) && x.key!=="palette" && !pinned(x.field)
    && (!empty || (!x.field?.rejected && !effective(x.field)?.length)));
}
const editorial=computed(()=>{
  const text=(f?:Field)=>String(effective(f)??"");
  return metadataIssues(text(m.value.fields.title),text(m.value.fields.description),d.value.picks.map(p=>{
    const f=m.value.works[p.frame].fields;
    return {title:text(f.title),alt:text(f.alt)};
  }));
});
const consent=ref<VisionSelection>();
const canAnalyze=computed(()=>!!catalog.value && d.value.privacy!=="private");
const sensitive=computed(()=>d.value.privacy!=="public");
const agreed=ref(false);
const selected=computed(()=>d.value.picks.filter(p=>!consent.value?.target || p.frame===consent.value.target));
const send=()=>{
  if(locked.value)return;
  const command=confirmedSelection(consent.value,d.value.privacy,agreed.value);
  if (!command) return;
  const {onlyEmpty,...params}=command;
  emit("edit",onlyEmpty?"fill":"vision",params);
  consent.value=undefined;
};
function ask(target=0,field="",refresh=true,onlyEmpty=false) {
  if(locked.value)return;
  agreed.value=false;
  if(canAnalyze.value) consent.value={target,field,refresh,onlyEmpty};
}
if(catalog.value && m.value.state==="local" && available()) ask(0,"",false);
watch(locked,v=>{if(v)drag.value=0;},{flush:"sync"});
const input=ref("");
const format=(v?:Value)=>Array.isArray(v)?v.join(", "):v??"";
function start(target:number,field:string,v?:Value) {
  if(locked.value)return;
  editing.value={target,field};
  input.value=format(v);
}
function change(target:number,field:string,operation:string,value:Value|null=null) {
  if(!props.editable || (editing.value && (editing.value.target!==target || editing.value.field!==field)))return;
  emit("edit","metadata",{target,field,operation,value});
}
function save(target:number,field:string) {
  change(target,field,"set",manualValue(field,input.value));
}
function guard(e:BeforeUnloadEvent){e.preventDefault();}
watch(editing,v=>{
  emit("editing",!!v);
  if(v)window.addEventListener("beforeunload",guard);
  else window.removeEventListener("beforeunload",guard);
});
onBeforeUnmount(()=>{window.removeEventListener("beforeunload",guard);emit("editing",false);});
watch(()=>d.value.revision,()=>{
  const edited=editing.value;
  editing.value=undefined;
  if(edited)jump(edited.target,edited.field);
});
watch(editing,e=>{if(e) nextTick(()=>fieldsPanel.value?.querySelector<HTMLElement>("form textarea,form select")?.focus());});
const sections=computed(()=>[
  {name:"Выпуск",target:0,keys:catalog.value ? releaseFields.filter(k=>k!=="theme") : releaseFields,fields:m.value.fields},
  {name:"Сцена "+frame.value,target:frame.value,keys:applicableFields(d.value.contentMode),fields:work.value.fields},
]);
</script>
<template>
  <div class="metadata" :class="{collapsed:!panel,narrow:!rail,checking:!editable}">
    <div v-if="consent" class="consent">
      <h3>Передать изображения в OpenAI через Codex Vision?</h3>
      <p>Выбрано {{ selected.length }} · JPEG до {{ previewEdge }} пикселей по длинной стороне. Только уменьшенные копии без встроенных данных, заказов, промптов и оценок.</p>
      <p v-if="selected.length>chunkSize">Серия будет разделена на группы до {{ chunkSize-1 }} кадров. В первый запрос войдёт также общий лист выбранных миниатюр.</p>
      <p v-if="consent.field">Предложить другой вариант поля «{{ labels[consent.field] }}». Сравните с текущим значением перед применением.</p>
      <p v-else>{{consent.onlyEmpty?"Заполним только пустые поля.":"Обновим незакреплённые поля."}} Ручные правки и закреплённые значения сохранятся.</p>
      <div class="strip">
        <div v-for="p in selected" :key="p.frame" class="thumb">
          <Thumb :id="d.collectionId" :file="file(p.frame).image" :stamp="file(p.frame).stamp" :profile="p.premium?.profile" :sha256="p.sha256"/>
          <span>{{ p.frame }} · В{{ p.variant }}</span>
        </div>
      </div>
      <label v-if="sensitive"><input type="checkbox" v-model="agreed" /> Подтверждаю, что выбранные кадры не относятся к частному заказу и разрешены к передаче в OpenAI</label>
      <div class="row">
        <button class="btn primary" :disabled="sensitive && !agreed" @click="send">Передать в Vision</button>
        <button class="btn" @click="consent=undefined">Оставить локальные предложения</button>
      </div>
      <small>Это подготовка локального черновика. Публикации не будет.</small>
    </div>
    <template v-else>
      <div class="top">
        <button class="btn sm" :aria-pressed="rail" @click="rail=!rail">Лента</button>
        <button class="btn sm" :aria-pressed="panel" :disabled="!!editing" @click="panel=!panel">Поля</button>
        <span>{{d.picks.findIndex(p=>p.frame===frame)+1}} / {{d.picks.length}}</span>
        <small v-if="!editable">Только просмотр</small>
        <button class="link" :disabled="locked" @click="!locked && emit('replace',frame)">Заменить кадр</button>
        <button class="link" :disabled="locked || d.cover===frame" @click="command('cover',{frame})">{{d.cover===frame?'★ Обложка':'☆ На обложку'}}</button>
        <b v-if="d.approval">✓ Выпуск подтверждён локально</b>
        <button v-else-if="firstProblem" class="btn primary sm" :disabled="locked" @click="jump(firstProblem.target,firstProblem.field)">Проверить поля · {{problems.filter(p=>p.field).length}}</button>
        <small v-else-if="problems.length">Предпросмотр пока недоступен</small>
        <button v-else class="btn primary sm" :disabled="locked" @click="command('review',{})">Предпросмотр выпуска</button>
      </div>
      <aside v-if="rail">
        <button v-for="(p,i) in d.picks" :key="p.frame" class="tile" :aria-label="'Кадр '+(i+1)" :aria-pressed="frame===p.frame"
          :disabled="!!editing || adjusting" @click="frame=p.frame" :draggable="!locked"
          @dragstart="startDrag($event,p.frame)" @dragend="drag=0"
          @dragover="!locked && drag && $event.preventDefault()" @drop="drop($event,p.frame,i)"
          :title="locked?'Только просмотр':'Перетащите или используйте Alt + ↑ / ↓'"
          @keydown.alt.up="sort($event,p.frame,i,-1)" @keydown.alt.down="sort($event,p.frame,i,1)">
          <Thumb :id="d.collectionId" :file="file(p.frame).image" :stamp="file(p.frame).stamp" :profile="p.premium?.profile" :sha256="p.sha256"/>
          <span>{{i+1}} {{d.cover===p.frame?'★':''}}</span>
          <b v-if="problems.some(e=>e.target===p.frame)">!</b><em v-else-if="m.works[p.frame]?.warnings.length">●</em>
        </button>
      </aside>
      <ReleaseCanvas :work="work" :src="canvasUrl" :ratios="catalog?.ratios??[19.5,20,16,18]"
        :title="String(effective(work.fields.title)??'Сцена '+frame)" :disabled="!!editing || !editable" @adjusting="adjusting=$event"
        @save="(key,value,operation)=>change(frame,key,operation??'set',value)"/>
      <div v-show="panel" ref="fieldsPanel" class="fields" :inert="!editable">
        <div class="row summary">
          <button v-if="canAnalyze" class="btn primary sm" :disabled="locked || !available()" @click="ask(0,'',false)">Заполнить через Vision</button>
          <small role="status">{{filled}} из {{all.length}} · {{states[m.state]}}</small>
        </div>
        <p v-if="!available() && pins.length" class="note">Значения закреплены. Чтобы обновить одно поле, выберите «Обновить» рядом с ним.</p>
        <details class="actions">
          <summary>Действия · закреплено {{pins.length}} из {{all.length}}</summary>
          <div class="row">
            <button v-if="canAnalyze && available(0,true)" class="link" :disabled="locked" @click="ask(0,'',false,true)">Заполнить пустые поля</button>
            <button v-if="canAnalyze && available(frame)" class="link" :disabled="locked" @click="ask(frame)">Обновить работу {{frame}}</button>
            <button v-if="canAnalyze && available()" class="link" :disabled="locked" @click="ask()">Повторить анализ серии</button>
            <button v-if="all.some(x=>x.target===frame && effective(x.field)?.length && !pinned(x.field))" class="link" :disabled="locked" @click="command('accept',{target:frame})">Закрепить работу {{frame}}</button>
            <button v-if="pins.some(x=>x.target===frame)" class="link" :disabled="locked" @click="command('unlock',{target:frame})">Снять закрепление работы {{frame}}</button>
            <button v-if="all.some(x=>effective(x.field)?.length && !pinned(x.field))" class="link" :disabled="locked" @click="command('accept',{target:0})">Принять и закрепить выпуск</button>
            <button v-if="pins.length || isCoverPinned" class="link" :disabled="locked" @click="command('unlock',{target:0})">Снять все закрепления</button>
          </div>
          <small>Закрепление защищает заполненные значения, фокус и области от замены. Снятие сохраняет данные до следующего анализа.</small>
          <small v-if="work.regions">Защищённые области · {{work.regions.length}} · {{work.regionsSource?"Vision":"Источник неизвестен"}} {{work.regionsPinned?"· закреплено":""}}</small>
        </details>
        <p v-if="editorial.length" class="note warn">{{editorial.join(" · ")}}</p>
        <p v-if="work.warnings.length" class="note warn">{{compactWarnings.join(" · ")}}</p>
        <div class="row"><i v-for="color in [...work.dominant,...work.accents]" :key="color" class="swatch" :title="color" :style="{background:color}"/><small>{{work.width}} × {{work.height}}</small></div>
        <details v-if="problems.length"><summary>Обязательные поля · {{problems.length}}</summary>
          <button v-for="e in problems" :key="e.target+e.field" class="issue link" :disabled="locked" @click="jump(e.target,e.field)">
            {{e.target?'Кадр '+e.target:'Выпуск'}} {{e.field?" · "+labels[e.field]:""}} · {{e.message}}
          </button>
        </details>
        <label class="row">Дата выпуска <input type="date" data-key="0date" :disabled="locked" :value="d.publishedAt" @change="command('date',{publishedAt:($event.target as HTMLInputElement).value})"></label>
        <p v-if="d.contentMode==='scenery' && d.metadata?.contract?.catalog.mobileScenery?.capability !== 'mobile.scenery.v1'" class="note warn">Локации можно подготовить локально. Публикация недоступна, пока сайт требует цвет волос.</p>
        <p v-if="d.privacy==='private'" class="note">Частная коллекция. Доступны локальные предложения и ручное заполнение.</p>
        <p v-if="!catalog" class="note warn">Нет проверенного каталога. Заполните поля вручную и проверьте подключение к сайту перед публикацией.</p>
        <p v-if="m.error" role="alert" class="note warn">{{ m.error }}</p>
        <div class="row">
          <small>Обложка · {{sources[d.coverSource??"unknown"]}}{{isCoverPinned?" · закреплено":""}}</small>
          <button class="link" :disabled="locked" @click="command(isCoverPinned?'unlockCover':'pinCover',{})">{{isCoverPinned?'Снять закрепление':'Закрепить'}}</button>
        </div>
        <div v-if="m.localCover && !m.recommended" class="row">
          <small>Локальная обложка · сцена {{ m.localCover.frame }} · {{ m.localCover.reason }}</small>
          <button v-if="m.localCover.frame!==d.cover" class="link" :disabled="locked" @click="command('suggestCover',{frame:m.localCover.frame})">Применить обложку</button>
        </div>
        <div v-if="m.recommended" class="row">
          <small>Обложка Vision · сцена {{ m.recommended }}</small>
          <button v-if="m.recommended!==d.cover" class="link" :disabled="locked" @click="command('suggestCover',{frame:m.recommended})">Применить обложку</button>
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
              <button class="value" :data-key="s.target+key" :disabled="locked" :aria-label="'Изменить · '+s.name+' · '+labels[key]" @click="start(s.target,key,effective(s.fields[key]))">{{ format(effective(s.fields[key])) || "Заполнить" }}</button>
              <div v-if="s.fields[key]?.vision !== undefined || (['title','description','alt','tags'].includes(key) && s.fields[key]?.local?.length && s.fields[key]?.manual===undefined)" class="row suggestion">
                <small v-if="s.fields[key]?.manual!==undefined || s.fields[key]?.compare">Vision · {{ format(s.fields[key].vision) }}</small>
                <button class="link" :disabled="locked" @click="change(s.target,key,'accept')">{{ s.fields[key]?.manual!==undefined ? "Заменить и закрепить" : "Принять и закрепить" }}</button>
                <button class="link" :disabled="locked" @click="change(s.target,key,'reject')">Отклонить</button>
              </div>
            </div>
            <div>
              <small v-if="effective(s.fields[key])">{{ sources[origin(s.fields[key])] }}{{pinned(s.fields[key])?" · закреплено":""}}{{s.fields[key]?.stale?" · проверьте":""}}</small>
              <button v-if="pinned(s.fields[key])" class="link" :disabled="locked" @click="change(s.target,key,'unlock')">Снять закрепление</button>
              <button v-if="s.fields[key]?.stale" class="link" :disabled="locked" @click="change(s.target,key,'keep')">Оставить правку</button>
              <button v-if="s.fields[key]?.suggestion && !s.fields[key]?.vision && !s.fields[key]?.accepted" class="link" :disabled="locked" @click="change(s.target,key,'restore')">Вернуть Vision</button>
              <button v-if="canAnalyze && key!=='palette'" class="link" :disabled="locked" @click="ask(s.target,key)">Обновить</button>
            </div>
          </div>
          <ReleaseThemes :can-analyze="canAnalyze" v-if="!s.target && catalog" :field="m.fields.theme" :catalog="catalog" :locked="locked"
            @unlock="change(0,'theme','unlock')" @set="change(0,'theme','set',$event)" @refresh="ask(0,'theme')"
            @accept="change(0,'theme','accept')" @reject="change(0,'theme','reject')" />
        </div>
        <details><summary>Об анализе</summary>
          <p>{{ (m.stats.ms/1000).toFixed(1) }} с · запросов {{m.stats.requests}} · токенов {{m.stats.tokens??'—'}} {{m.stats.cached?'· кэш':''}}</p>
        </details>
      </div>
    </template>
  </div>
</template>
<style scoped>
.metadata{display:grid;grid-template-columns:var(--rail,116px) minmax(0,1fr) var(--fields,clamp(380px,26vw,520px));grid-template-rows:auto minmax(0,1fr);flex:1;min-height:0}
.metadata:has(.consent){grid-template-rows:minmax(0,1fr)}
.collapsed{--fields:0px}.narrow{--rail:0px}
:deep(.canvas){grid-column:2;grid-row:2}
.actions .row{margin:8px 0}.summary{justify-content:space-between}.fields .line .link{display:block;max-width:100%;overflow-wrap:anywhere;margin-top:3px}.top{grid-column:1/-1;display:flex;flex-wrap:wrap;align-items:center;gap:16px;padding:10px 24px;border-bottom:1px solid var(--line);font-size:14px}
.top>:last-child{margin-left:auto}.top b{color:#8eebcf}
.checking .tile{cursor:pointer}
.checking .top button:disabled,.checking .fields{opacity:.6}
.tile :deep(img){-webkit-user-drag:none}
aside{overflow:auto;padding:14px;grid-column:1;grid-row:2}
.tile{display:block;position:relative;padding:0;width:100%;aspect-ratio:.72;border-radius:10px;border:2px solid transparent;overflow:hidden;background:var(--bg);margin-bottom:12px;color:white;cursor:grab}
.tile[aria-pressed=true]{border-color:#baa0ff;box-shadow:0 0 0 2px #866eef77}
.tile :deep(img){width:100%;height:100%;object-fit:cover;pointer-events:none}
.tile span,.tile em,.tile b{position:absolute;background:#111119c9;bottom:4px;left:4px;border-radius:6px;padding:3px 6px;font-size:12px}
.tile b,.tile em{bottom:auto;left:auto;top:3px;right:3px;color:#edbf6c}.tile b{color:#ff8490}
.issue{display:block;text-align:left;margin:8px 0}
input[type=date]{background:var(--panel-2);color:var(--text);border:0;border-radius:7px;padding:7px;color-scheme:dark}
.fields{grid-column:3;grid-row:2;overflow-wrap:anywhere}
.fields .link{font-size:13px;text-align:left}
.fields .line:not(:hover):not(:focus-within) .link{opacity:.68}
.fields .line .link{transition:opacity .15s}
.fields .line button:focus-visible{outline:2px solid var(--accent-2)}
.fields .line form{grid-column:2/-1}
.fields .line:has(form)>div:last-child{display:none}
@media(max-width:1300px){.metadata:not(.narrow){--rail:86px}.metadata:not(.collapsed){--fields:350px}.metadata .fields{padding:14px}aside{padding:10px}}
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
.line { display:grid; grid-template-columns:74px minmax(0,1fr) 76px; gap:6px; padding:12px 0; border-bottom:1px solid var(--line); align-items:start }
.value { text-align:left; color:var(--text); background:var(--panel-2); padding:9px 12px; border:0; border-radius:8px; width:100%; overflow-wrap:anywhere; line-height:1.45 }
.value:hover { background:var(--panel-3) }
small,summary,details { font-size:13px; color:var(--text-2); line-height:1.55 }
h4 { color:var(--accent-2) }
.suggestion,form .row { margin-top:8px }
textarea,select { width:100% }
summary { cursor:pointer }
@media(max-width:900px){.metadata{display:block;overflow:auto}.line{grid-template-columns:76px minmax(0,1fr) 80px}.metadata aside{display:flex;max-height:108px;gap:8px}.tile{width:60px;flex:none}.metadata :deep(.canvas){height:48vh}.fields{overflow:visible}}
</style>
