<script setup lang="ts">
import {ref} from "vue";
const props=defineProps<{id:string}>();
const rows=ref<{file:string;retries?:{n:number;state:string;reason?:string;level?:string;seed?:number;premium?:string[]}[];faces?:{x:number;y:number;w:number;h:number}[]|null;width?:number;height?:number;flags:{confidence:string;message:string}[]}[]>([]);
const state=ref("");
async function check(e:Event){
 if(!(e.target as HTMLDetailsElement).open)return;
 state.value="Проверяем PNG…";
 try{
  const r=await fetch("/api/quality/check/"+encodeURIComponent(props.id));
  if(!r.ok)throw Error();
  rows.value=await r.json();state.value="";
 }catch{state.value="Не удалось проверить коллекцию";}
}
</script>
<template>
 <details class="quality" @toggle="check">
  <summary>Локальная проверка</summary>
  <p>Проверьте лицо, кисти и анатомию вручную. Подсказки основаны на пикселях и постановке. Оценки не меняются.</p>
  {{state}}
  <article v-for="r of rows" :key="r.file">
   {{r.file}} · {{r.width?r.width+'×'+r.height:'размер неизвестен'}}
   <span v-if="!r.flags.length"> · без технических замечаний</span>
   <div v-if="r.faces?.length" class="faces">
    <img :src="'/api/collections/'+encodeURIComponent(id)+'/images/'+encodeURIComponent(r.file)" alt="Обнаруженные лица">
    <i v-for="(face,i) of r.faces" :key="i" :style="{left:face.x*100+'%',top:face.y*100+'%',width:face.w*100+'%',height:face.h*100+'%'}"></i>
   </div>
   <details v-for="retry of r.retries" :key="retry.n">
    <summary>Повтор {{retry.n}} · {{retry.reason || 'нужна проверка'}} · {{retry.level || retry.state}}</summary>
    <div v-if="retry.state==='done' && retry.level!=='Failed'" class="comparison">
     <img :src="'/api/collections/'+encodeURIComponent(id)+'/images/'+encodeURIComponent(r.file)" alt="Первая попытка">
     <a :href="'/api/quality/retry/'+encodeURIComponent(id)+'/'+encodeURIComponent(r.file)+'/'+retry.n" download>
      <img :src="'/api/quality/retry/'+encodeURIComponent(id)+'/'+encodeURIComponent(r.file)+'/'+retry.n" alt="Скачать повтор">Seed {{retry.seed}}
     </a>
     <a v-for="profile of retry.premium" :key="profile" :href="'/api/premium/'+encodeURIComponent(id)+'/'+encodeURIComponent(r.file)+'.retry-'+retry.n+'.png?image=1&profile='+profile" download>Premium {{profile}}</a>
    </div>
    <span v-else>Сверьте историю ComfyUI перед повтором</span>
   </details>
   <div v-for="f of r.flags" :key="f.message">{{f.message}} · уверенность {{f.confidence}}</div>
  </article>
 </details>
</template>
<style scoped>
.quality{margin:10px 0;padding:12px 16px;background:#191923;border:1px solid #343443;border-radius:12px;font-size:14px;line-height:1.6}
summary{cursor:pointer;color:#d4beff}
article{margin-top:8px}article div{color:#eccfa2}
.faces{position:relative;width:min(100%,360px);overflow:hidden}.faces img{display:block;width:100%}.faces i{position:absolute;border:2px solid #68f4cc}
.comparison{display:grid;grid-template-columns:1fr 1fr;gap:8px}.comparison img{width:100%}
</style>
