<script setup lang="ts">
import {ref} from "vue";
const props=defineProps<{id:string}>();
const rows=ref<{file:string;width?:number;height?:number;flags:{confidence:string;message:string}[]}[]>([]);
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
   <div v-for="f of r.flags" :key="f.message">{{f.message}} · уверенность {{f.confidence}}</div>
  </article>
 </details>
</template>
<style scoped>
.quality{margin:10px 0;padding:12px 16px;background:#191923;border:1px solid #343443;border-radius:12px;font-size:14px;line-height:1.6}
summary{cursor:pointer;color:#d4beff}
article{margin-top:8px}article div{color:#eccfa2}
</style>
