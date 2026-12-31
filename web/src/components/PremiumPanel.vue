<script setup lang="ts">
import {nextTick,ref,watch} from "vue";
import {imageUrl} from "../api";
import {running,run,cancelGeneration} from "../store";
const props=defineProps<{id:string;files:string[]}>();
const open=ref(false),selected=ref<string[]>([]),busy=ref(false),message=ref(""),compare=ref(""),full=ref(false);
const info=ref<Record<string,{status:string;w:number;h:number;error?:string;seconds?:number}>>({});
const url="/api/premium/"+encodeURIComponent(props.id);
async function refresh(){
 if(!open.value)return;
 for(const f of props.files) info.value[f]=await (await fetch(url+"/"+f)).json();
}
watch([open,()=>props.files.join(),running],()=>refresh().catch(()=>message.value="Нет связи с Library"));
async function start(){
 busy.value=true;
 message.value="";
 try{
  const res=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({files:selected.value})});
  if(!res.ok)message.value=(await res.json()).error;
  else selected.value=[];
  await refresh();
 }catch{message.value="Связь прервана. Обновите статус перед повтором.";}
 finally{busy.value=false;}
}
const panels=ref<HTMLElement[]>([]);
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
const labels:Record<string,string>={sending:"Сверьте историю",submitted:"Восстановить по ID",failed:"Повторить второй проход",queued:"В очереди"};
</script>
<template>
 <details class="premium" @toggle="open=($event.target as HTMLDetailsElement).open">
  <summary>Premium ×2 · улучшить и сравнить</summary>
  <p>Lanczos + Anima · локальная копия. Черты лица и украшения могут измениться. Производная не допускается как нативный оригинал сайта.</p>
  <div v-for="file in files" :key="file">
   <template v-for="r in [info[file]]">
    <span v-if="r?.error">{{file}} · {{r.error}}</span>
    <template v-else-if="r">
     <input v-if="!['done','sending'].includes(r.status)" v-model="selected" type="checkbox" :value="file" :aria-label="file" :disabled="busy">
     {{file}} · {{r.w}}×{{r.h}} → {{2*r.w}}×{{2*r.h}} {{labels[r.status]}}
     <button v-if="r.status==='done'" @click="compare=file">Сравнить · {{r.seconds?.toFixed(1)}} с</button>
    </template>
   </template>
  </div>
  <button :disabled="busy||running||!selected.length" @click="start">Улучшить выбранные · {{selected.length}}</button>
  <button v-if="run?.runId && running && run.title==='Premium ×2'" @click="cancelGeneration()">Остановить после кадра</button>
  {{message}}
  <Teleport to="body">
   <dialog v-if="compare" :ref="el=>(el as HTMLDialogElement)?.showModal()" @close="compare=''" class="pair">
    <button @click="compare=''">Закрыть</button>
    <button @click="zoom()">{{full?'Вписать':'1:1'}}</button>
    <section :class="{full}">
     <article v-for="(src,i) in [imageUrl(id,compare),url+'/'+compare+'?image=1']" :key="src">
      <a :href="src" :download="(i?'premium-':'original-')+compare">{{i?'Premium ×2':'Оригинал'}} ↓</a>
      <div ref="panels"><img @dblclick="zoom($event)" :src="src" :alt="i?'Premium':'Оригинал'"></div>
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
button:disabled{opacity:.5;cursor:default}
.pair{margin:auto;width:94vw}
.pair::backdrop{background:#080712df}
section{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
article div{overflow:auto;height:70vh}
img{cursor:zoom-in;display:block;margin:auto;width:100%;height:100%;object-fit:contain}
.full img{cursor:zoom-out;width:auto;height:auto;max-width:none;max-height:none}
</style>
