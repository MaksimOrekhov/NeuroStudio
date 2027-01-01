<script setup lang="ts">
import {computed,nextTick,ref,watch} from "vue";
import {isRetryVersion,preferred,preferredUrl} from "../preferred";
import {imageUrl} from "../api";
import {running,run,cancelGeneration} from "../store";
const props=defineProps<{id:string;files:string[]}>();
const open=ref(false),selected=ref<string[]>([]),busy=ref(false),message=ref(""),compare=ref(""),full=ref(false);
type FaceBox={x:number;y:number;w:number;h:number};
const info=ref<Record<string,{finalCheck?:{level:string;countChanged:boolean;faces?:FaceBox[];flags?:{message:string}[]};check?:{level:string;skip:boolean;flags:{message:string}[]};status:string;w:number;h:number;error?:string;operation?:string;preferred?:string;selected?:string;canRelease?:boolean;resume?:string[];seconds?:number}>>({});
const url=computed(()=>"/api/premium/"+encodeURIComponent(props.id));
const profile=ref("balanced");
const interrupted=ref<{group:string;items:{file:string;status:string}[];settings:{profile:string}}[]>([]);
let request=0;
watch(profile,()=>{selected.value=[];compare.value="";info.value={}});
watch(url,()=>{selected.value=[];compare.value="";info.value={};});
async function refresh(){
 const token=++request;
 const list=await (await fetch(url.value)).json();
 if(token!==request)return;
 for(const file of props.files){
  const key=props.id+"/"+file,choice=list.choices?.[file];
  if(["balanced","gentle","invalid"].includes(choice)||isRetryVersion(choice))preferred.set(key,choice);
  else preferred.delete(key);
  if(choice==="invalid")message.value="Проверьте сохранённый выбор версии";
 }
 if(!open.value)return;
 interrupted.value=list.groups??[];
 if(list.errors?.length)message.value="Есть повреждённые планы Premium. Проверьте копии метаданных.";
 const available=new Set([...props.files,...interrupted.value.flatMap(b=>b.items.map(i=>i.file))]);
 for(const f of available){
  const row=await (await fetch(url.value+"/"+encodeURIComponent(f)+"?profile="+profile.value)).json();
  if(token!==request)return;
  info.value[f]=row;
 }
 selected.value=selected.value.filter(f=>available.has(f)&&info.value[f]?.status!=="done");
}
watch([url,profile,open,()=>props.files.join(),running],()=>refresh().catch(()=>message.value="Нет связи с Library"),{immediate:true});
async function choose(file:string,choice:string){
 busy.value=true;
 try{
  const result=await fetch(url.value+"/preference",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({file,choice,profile:profile.value})});
  if(!result.ok)throw Error();
  await refresh();
 }catch{message.value="Не удалось сохранить выбор";}
 finally{busy.value=false;}
}
async function start(release?:string,key?:string){
 if(release&&!window.confirm("Проверили историю и очередь ComfyUI? Если задание уже выполнялось, новая отправка может создать дубль."))return;
 busy.value=true;
 message.value="";
 try{
  const res=await fetch(url.value,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({files:selected.value,release,key,profile:profile.value})});
  if(!res.ok)message.value=(await res.json()).error;
  else selected.value=[];
  await refresh();
 }catch{message.value="Связь прервана. Обновите статус перед повтором.";}
 finally{busy.value=false;}
}
const scale=ref(1),split=ref(false),divider=ref(50),hidden=ref(false);
async function resizeView(value:number,event?:WheelEvent){
 const el=panels.value[split.value?1:0];
 if(!el)return;
 const target=event?.currentTarget as HTMLElement|undefined;
 const rect=target?.getBoundingClientRect();
 const x=event&&rect?event.clientX-rect.left:el.clientWidth/2;
 const y=event&&rect?event.clientY-rect.top:el.clientHeight/2;
 const anchor=[(el.scrollLeft+x)/el.scrollWidth,(el.scrollTop+y)/el.scrollHeight];
 scale.value=Math.min(3,Math.max(.5,value));
 full.value=true;
 await nextTick();
 for(const panel of panels.value){
  panel.scrollLeft=anchor[0]*panel.scrollWidth-x;
  panel.scrollTop=anchor[1]*panel.scrollHeight-y;
 }
}
const panels=ref<HTMLElement[]>([]);
function align(event:Event){
 if(!full.value)return;
 const active=event.currentTarget as HTMLElement;
 for(const el of panels.value)if(el!==active){
  if(el.scrollLeft!==active.scrollLeft)el.scrollLeft=active.scrollLeft;
  if(el.scrollTop!==active.scrollTop)el.scrollTop=active.scrollTop;
 }
}
async function focusFace(face:FaceBox){
 scale.value=1;
 full.value=true;
 await nextTick();
 for(const el of panels.value){
  el.scrollLeft=(face.x+face.w/2)*el.scrollWidth-el.clientWidth/2;
  el.scrollTop=(face.y+face.h/2)*el.scrollHeight-el.clientHeight/2;
 }
}
async function zoom(event?:MouseEvent){
 let x=.5,y=.22;
 if(event){
  const img=event.currentTarget as HTMLImageElement;
  const scale=Math.min(img.clientWidth/img.naturalWidth,img.clientHeight/img.naturalHeight);
  x+=(event.offsetX-img.clientWidth/2)/(scale*img.naturalWidth);
  y=.5+(event.offsetY-img.clientHeight/2)/(scale*img.naturalHeight);
 }
 scale.value=1;
 full.value=!full.value;
 await nextTick();
 for(const el of panels.value){
  el.scrollLeft=x*el.scrollWidth-el.clientWidth/2;
  el.scrollTop=y*el.scrollHeight-el.clientHeight/2;
 }
}
watch(compare,()=>{full.value=false;hidden.value=false;split.value=false;divider.value=50;scale.value=1});
const labels:Record<string,string>={running:"Выполняется",recover:"Проверить отправку",cancelled:"Отменено",sending:"Сверьте историю",submitted:"Восстановить по ID",done:"Готово",available:"Доступно",failed:"Повторить второй проход",queued:"В очереди"};
</script>
<template>
 <details class="premium" @toggle="open=($event.target as HTMLDetailsElement).open">
  <summary>Premium ×2 · улучшить и сравнить</summary>
  <p>Lanczos + Anima · локальная копия. Черты лица и украшения могут измениться. Производная не допускается как нативный оригинал сайта.</p>
  <select v-model="profile" :disabled="busy||running" aria-label="Профиль Premium">
   <option value="balanced">Balanced · 0,22</option><option value="gentle">Gentle · 0,14 · мягкий портрет</option>
  </select>
  <div v-for="b in interrupted.filter(x=>x.settings.profile===profile)" :key="b.group">
   Группа {{b.group.slice(0,8)}} · {{b.items.map(i=>i.file).join(', ')}}
   <button :disabled="busy||running||!b.items.some(i=>info[i.file]?.status)" @click="selected=b.items.filter(i=>info[i.file]?.status).map(i=>i.file);start(undefined,b.group)">Продолжить доступные</button>
  </div>
  <div v-for="file in files" :key="file">
   <button v-if="preferred.get(id+'/'+file)==='invalid'||isRetryVersion(preferred.get(id+'/'+file))" :disabled="busy||running" @click="choose(file,'original')">Явно выбрать оригинал</button>
   <template v-for="r in [info[file]]">
    <span v-if="r?.error">{{file}} · {{r.error}}</span>
    <template v-else-if="r">
     <input v-if="r.status!=='done'" v-model="selected" type="checkbox" :value="file" :aria-label="file" :disabled="busy">
     <small v-if="r.check?.flags.length">{{r.check.level}} · {{r.check.flags.map(f=>f.message).join(' · ')}} {{r.check.skip&&r.status!=='done'?'Первый проход сохранён. Можно улучшить вручную.':''}}</small>
     <small v-if="r.finalCheck">
      После Premium · {{r.finalCheck.level}}
      {{r.finalCheck.countChanged?'· изменилось число обнаруженных лиц':''}}
      {{r.finalCheck.flags?.map(f=>f.message).join(' · ')}}
     </small>
     {{file}} · {{r.w}}×{{r.h}} → {{2*r.w}}×{{2*r.h}} {{labels[r.status]}}

     <button v-if="r.canRelease && r.operation" :disabled="busy||running" @click="selected=[file];start(r.operation)">Я проверил историю · разрешить повтор при отсутствии</button>
     <template v-if="r.status==='done'">
      <a v-if="isRetryVersion(preferred.get(id+'/'+file))" :href="preferredUrl(id,file)" download>Скачать выбранный повтор</a>
      <a v-else-if="preferredUrl(id,file)" :href="preferredUrl(id,file)" download>Скачать выбранный Premium</a>
      <span v-else-if="preferred.get(id+'/'+file)==='invalid'">Выберите версию заново</span>
      <a v-else :href="imageUrl(id,file)" download>{{r.preferred==='original'?'Оригинал':'Оригинал по умолчанию'}} ↓</a>
     </template>
     <button v-if="r.status==='done'" @click="compare=file">Сравнить · {{r.seconds?.toFixed(1)}} с</button>
    </template>
   </template>
  </div>
  <button :disabled="busy||running||!selected.length" @click="start()">Улучшить выбранные · {{selected.length}}</button>
  <button v-if="run?.runId && running && run.title==='Premium ×2'" @click="cancelGeneration()">Остановить после кадра</button>
  {{message}}
  <Teleport to="body">
   <dialog v-if="compare" :ref="el=>(el as HTMLDialogElement)?.showModal()" @close="compare=''" class="pair" @keydown.h="hidden=!hidden" @keydown.b="split=!split">
    <button @click="hidden=!hidden">{{hidden?'Показать':'Скрыть'}} · H</button>
    <template v-if="!hidden">
    <button :aria-pressed="split" @click="split=!split">{{split?'Рядом':'До / после'}} · B</button>
    <button v-for="k in [1,1.5,2]" :key="k" :aria-pressed="full&&scale===k" @click="resizeView(k)">{{k*100}}%</button>
    <button @click="compare=''">Закрыть</button>
    <button v-for="(face,i) of info[compare]?.finalCheck?.faces" :key="i" @click="focusFace(face)">Лицо {{i+1}}</button>
    <button @click="zoom()">{{full?'Вписать':'Premium 100%'}}</button>
    <button v-for="(label,key) in {original:'Использовать оригинал',premium:'Использовать Premium',reset:'Сбросить выбор'}" :key="key" :aria-pressed="(info[compare]?.preferred??'reset')===key" :disabled="running||busy" @click="choose(compare,key)">{{label}}</button>
    <p>Двойной щелчок по детали меняет масштаб. Выбор действует для скачивания, ZIP и мобильного выпуска. Оценки и X относятся к исходнику. Для Desktop нужен нативный QHD.</p>
    </template>
    <section :class="{full,split}">
     <input v-if="split" v-model.number="divider" class="divider" type="range" min="0" max="100" aria-label="Граница сравнения">
     <article v-for="(src,i) in [imageUrl(id,compare),url+'/'+compare+'?image=1&profile='+profile]" :key="src" :style="split&&i?{clipPath:'inset(0 0 0 '+divider+'%)'}:{}">
      <a :href="src" :download="(i?'premium-':'original-')+compare">{{i?'Premium ×2':'Оригинал'}} ↓</a>
      <div ref="panels" tabindex="0" @scroll="align" @wheel.ctrl.prevent="resizeView((full?scale:1)-Math.sign($event.deltaY)*.25,$event)"><img :style="full?{width:info[compare].w*2*scale+'px'}:{}" @dblclick="zoom($event)" :src="src" :alt="i?'Premium':'Оригинал'"></div>
     </article>
    </section>
   </dialog>
  </Teleport>
 </details>
</template>
<style scoped>
.premium,.pair{padding:16px;background:#1a1924;border:1px solid #393749;border-radius:14px;color:#e0dcea}
.premium{margin:12px 0;line-height:1.75}
summary,button{cursor:pointer}
button,a{display:inline-block;padding:7px 12px;border-radius:9px;color:#d9c6ff;background:#393152;margin:4px}
button[aria-pressed=true]{background:#7654b9}button:disabled{opacity:.5;cursor:default}
.pair{margin:auto;width:100vw;max-width:100vw;height:100dvh;max-height:100dvh;overflow:auto}
.split{position:relative;grid-template-columns:1fr}
.split article{grid-area:1/1}
.divider{position:absolute;inset:auto 0 0;width:100%;z-index:2;accent-color:#c5a1ff;cursor:ew-resize}
.split article:nth-of-type(2){background:#1a1924}
.split article:nth-of-type(2) div{border-left:0}
.pair::backdrop{background:#080712df}
section{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
article div{overflow:auto;height:70vh}
img{cursor:zoom-in;display:block;margin:auto;width:100%;height:100%;object-fit:contain}
.full img{cursor:zoom-out;width:auto;height:auto;max-width:none;max-height:none}
</style>
