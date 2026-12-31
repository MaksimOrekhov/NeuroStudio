<script setup lang="ts">
import QualityStats from "../components/QualityStats.vue";
import {ref,watch} from "vue";
import {imageUrl} from "../api";
import {go} from "../store";
import type {Choice} from "./core";
const props=defineProps<{choice:Choice}>();
const rows=ref<{id:string;file:string;method:string;best:boolean}[]>([]);
watch(()=>[props.choice.pose,props.choice.view,props.choice.revision],async(_,__,cleanup)=>{
 const abort=new AbortController();cleanup(()=>abort.abort());
 rows.value=[];
 const c=props.choice;
 try{
  const res=await fetch("/api/quality/examples?"+new URLSearchParams({pose:c.pose,view:c.view,revision:String(c.revision),pack:c.pack}),{signal:abort.signal});
  if(res.ok)rows.value=await res.json();
 }catch{}
},{immediate:true});
</script>
<template>
 <details><summary>Примеры из Library · {{rows.length}}</summary>
  <div v-if="rows.length" class="examples">
   <button v-for="r of rows" :key="r.id+r.file" @click="go('library',r.id)">
    <img :src="imageUrl(r.id,r.file)" loading="lazy" alt="Результат Anima">{{r.best?'★ ':''}}{{r.method}}
   </button>
  </div>
  <small v-else>Для этого вида пока нет доступных работ.</small>
 </details>
 <QualityStats :choice="choice" />
</template>
<style scoped>
.examples{display:flex;gap:6px;overflow:auto}
button{color:inherit;cursor:pointer;background:transparent}
img{display:block;width:85px;height:104px;object-fit:contain}
</style>
