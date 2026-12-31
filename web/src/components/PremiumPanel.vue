<script setup lang="ts">
import {computed,nextTick,ref,watch} from "vue";
import {imageUrl} from "../api";
import {running,run,cancelGeneration} from "../store";
const props=defineProps<{id:string;files:string[]}>();
const open=ref(false),selected=ref<string[]>([]),busy=ref(false),message=ref(""),compare=ref(""),full=ref(false);
const info=ref<Record<string,{check?:{level:string;skip:boolean;flags:{message:string}[]};status:string;w:number;h:number;error?:string;operation?:string;preferred?:string;resume?:string[];seconds?:number}>>({});
const url=computed(()=>"/api/premium/"+encodeURIComponent(props.id));
const profile=ref("balanced");
const interrupted=ref<{group:string;items:{file:string;status:string}[];settings:{profile:string}}[]>([]);
let request=0;
watch(profile,()=>{selected.value=[];compare.value="";info.value={}});
watch(url,()=>{selected.value=[];compare.value="";info.value={};});
async function refresh(){
 const token=++request;
 if(!open.value)return;
 const list=await (await fetch(url.value)).json();
 if(token!==request)return;
 interrupted.value=list.groups??[];
 if(list.errors?.length)message.value="Есть повреждённые планы Premium. Проверьте копии метаданных.";
 for(const f of props.files){
  const row=await (await fetch(url.value+"/"+encodeURIComponent(f)+"?profile="+profile.value)).json();
  if(token!==request)return;
  info.value[f]=row;
 }
 selected.value=selected.value.filter(f=>props.files.includes(f)&&info.value[f]?.status!=="done");
}
watch([url,profile,open,()=>props.files.join(),running],()=>refresh().catch(()=>message.value="Нет связи с Library"));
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
const panels=ref<HTMLElement[]>([]);
function align(event:Event){
 if(!full.value)return;
 const active=event.currentTarget as HTMLElement;
 for(const el of panels.value)if(el!==active){
  if(el.scrollLeft!==active.scrollLeft)el.scrollLeft=active.scrollLeft;
  if(el.scrollTop!==active.scrollTop)el.scrollTop=active.scrollTop;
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
 full.value=!full.value;
 await nextTick();
 for(const el of panels.value){
  el.scrollLeft=x*el.scrollWidth-el.clientWidth/2;
  el.scrollTop=y*el.scrollHeight-el.clientHeight/2;
 }
}
watch(compare,()=>{full.value=false;});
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
   <button :disabled="busy||running" @click="selected=b.items.filter(i=>files.includes(i.file)&&info[i.file]?.status).map(i=>i.file);start(undefined,b.group)">Продолжить доступные</button>
  </div>
  <div v-for="file in files" :key="file">
   <template v-for="r in [info[file]]">
    <span v-if="r?.error">{{file}} · {{r.error}}</span>
    <template v-else-if="r">
     <input v-if="r.status!=='done'" v-model="selected" type="checkbox" :value="file" :aria-label="file" :disabled="busy">
     <small v-if="r.check?.flags.length">{{r.check.level}} · {{r.check.flags.map(f=>f.message).join(' · ')}} {{r.check.skip&&r.status!=='done'?'Первый проход сохранён. Можно улучшить вручную.':''}}</small>
     {{file}} · {{r.w}}×{{r.h}} → {{2*r.w}}×{{2*r.h}} {{labels[r.status]}}

     <button v-if="r.status==='recover' && r.operation" :disabled="busy||running" @click="selected=[file];start(r.operation)">Я проверил историю · разрешить повтор при отсутствии</button>
     <template v-if="r.status==='done'">
      <a :href="r.preferred==='premium'?url+'/'+file+'?image=1&profile='+profile:imageUrl(id,file)" download>{{r.preferred==='premium'?'Premium':r.preferred==='original'?'Оригинал':'Оригинал по умолчанию'}} ↓</a>
     </template>
     <button v-if="r.status==='done'" @click="compare=file">Сравнить · {{r.seconds?.toFixed(1)}} с</button>
    </template>
   </template>
  </div>
  <button :disabled="busy||running||!selected.length" @click="start()">Улучшить выбранные · {{selected.length}}</button>
  <button v-if="run?.runId && running && run.title==='Premium ×2'" @click="cancelGeneration()">Остановить после кадра</button>
  {{message}}
  <Teleport to="body">
   <dialog v-if="compare" :ref="el=>(el as HTMLDialogElement)?.showModal()" @close="compare=''" class="pair">
    <button @click="compare=''">Закрыть</button>
    <button @click="zoom()">{{full?'Вписать':'Premium 100%'}}</button>
    <button v-for="(label,key) in {original:'Использовать оригинал',premium:'Использовать Premium',reset:'Сбросить выбор'}" :key="key" :aria-pressed="(info[compare]?.preferred??'reset')===key" :disabled="running||busy" @click="choose(compare,key)">{{label}}</button>
    <p>Одинаковый масштаб · двойной щелчок по детали. Выбор для локального скачивания. Оценки, X и выпуски остаются у исходника.</p>
    <section :class="{full}">
     <article v-for="(src,i) in [imageUrl(id,compare),url+'/'+compare+'?image=1&profile='+profile]" :key="src">
      <a :href="src" :download="(i?'premium-':'original-')+compare">{{i?'Premium ×2':'Оригинал'}} ↓</a>
      <div ref="panels" tabindex="0" @scroll="align"><img :style="full?{width:info[compare].w*2+'px'}:{}" @dblclick="zoom($event)" :src="src" :alt="i?'Premium':'Оригинал'"></div>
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
.pair{margin:auto;width:94vw}
.pair::backdrop{background:#080712df}
section{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
article div{overflow:auto;height:70vh}
img{cursor:zoom-in;display:block;margin:auto;width:100%;height:100%;object-fit:contain}
.full img{cursor:zoom-out;width:auto;height:auto;max-width:none;max-height:none}
</style>
