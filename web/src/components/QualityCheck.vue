<script setup lang="ts">
import {ref} from "vue";
import {app,running} from "../store";
import {preferred} from "../preferred";
const props=defineProps<{id:string}>();
const categories={technical:"PNG",background:"Фон",face:"Лица",composition:"Композиция",pose:"Поза",anatomy:"Анатомия",artistic:"Художественная оценка"};
const statuses={Pass:"без замечаний",Failed:"ошибка",Warning:"проверьте",Partial:"частично",Unknown:"неизвестно","Not Checked":"нет проверки"};
type Checks=Record<keyof typeof categories,keyof typeof statuses>;
const rows=ref<{file:string;checks?:Checks;retries?:{n:number;state:string;reason?:string;level?:string;seed?:number;premium?:string[]}[];faces?:{x:number;y:number;w:number;h:number;uncertain?:boolean}[]|null;width?:number;height?:number;flags:{confidence:string;message:string}[]}[]>([]);
const state=ref("");
const selectionError=ref("");
const saving=ref(false);
const retryProfile=ref<"balanced"|"gentle">("balanced");
async function improveRetry(file:string,n:number){
 if(saving.value||running.value)return;
 const id=props.id;
 saving.value=true;
 selectionError.value="";
 try{
  const response=await fetch("/api/premium/"+encodeURIComponent(id),{
   method:"POST",headers:{"Content-Type":"application/json"},
   body:JSON.stringify({files:[file+".retry-"+n+".png"],profile:retryProfile.value}),
  });
  if(!response.ok)throw Error((await response.json().catch(()=>({}))).error??"Не удалось улучшить повтор");
  if(props.id===id)await loadChecks();
 }catch(error){selectionError.value=String((error as Error).message);}
 finally{saving.value=false;}
}
async function choose(file:string,choice:string){
 if(saving.value)return;
 saving.value=true;
 selectionError.value="";
 const id=props.id;
 try{
  const url="/api/premium/"+encodeURIComponent(id)+"/preference";
  const result=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({file,choice})});
  if(!result.ok)throw Error((await result.json().catch(()=>({}))).error??"Не удалось сохранить выбор");
  const key=id+"/"+file;
  if(choice==="original")preferred.delete(key);
  else preferred.set(key,choice);
 }catch(error){selectionError.value=String((error as Error).message);}
 finally{saving.value=false;}
}
async function check(e:Event){
 if(!(e.target as HTMLDetailsElement).open)return;
 await loadChecks();
}
async function loadChecks(){
 const id=props.id;
 state.value="Проверяем PNG…";
 try{
  const r=await fetch("/api/quality/check/"+encodeURIComponent(id));
  if(!r.ok)throw Error();
  const result=await r.json();
  if(id===props.id){rows.value=result;state.value="";}
 }catch{if(id===props.id)state.value="Не удалось проверить коллекцию";}
}
</script>
<template>
 <details class="quality" @toggle="check">
  <summary>Локальная проверка</summary>
  <p>Техническая проверка не определяет готовность к публикации. Сверьте позу, анатомию, выражение лица и кадрирование вручную. Оценки не меняются.</p>
  {{state}}
  <p v-if="selectionError" role="alert">{{selectionError}}</p>
  <article v-for="r of rows" :key="r.file">
   {{r.file}} · {{r.width?r.width+'×'+r.height:'размер неизвестен'}}
   <ul v-if="r.checks">
    <li v-for="(label,key) in categories" :key="key" :class="r.checks[key]">{{label}} · {{statuses[r.checks[key]]}}</li>
   </ul>
   <div v-if="r.faces?.length" class="faces">
    <img :src="'/api/collections/'+encodeURIComponent(id)+'/images/'+encodeURIComponent(r.file)" alt="Обнаруженные лица">
    <i v-for="(face,i) of r.faces" :key="i" :class="{uncertain:face.uncertain}" :style="{left:face.x*100+'%',top:face.y*100+'%',width:face.w*100+'%',height:face.h*100+'%'}"></i>
   </div>
   <details v-for="retry of r.retries" :key="retry.n">
    <summary>Повтор {{retry.n}} · {{retry.reason || 'нужна проверка'}} · {{retry.level || retry.state}}</summary>
    <div v-if="retry.state==='done' && retry.level!=='Failed'" class="comparison">
     <img :src="'/api/collections/'+encodeURIComponent(id)+'/images/'+encodeURIComponent(r.file)" alt="Первая попытка">
     <a :href="'/api/quality/retry/'+encodeURIComponent(id)+'/'+encodeURIComponent(r.file)+'/'+retry.n" download>
      <img :src="'/api/quality/retry/'+encodeURIComponent(id)+'/'+encodeURIComponent(r.file)+'/'+retry.n" alt="Скачать повтор">Seed {{retry.seed}}
     </a>
     <a v-for="profile of retry.premium" :key="profile" :href="'/api/premium/'+encodeURIComponent(id)+'/'+encodeURIComponent(r.file)+'.retry-'+retry.n+'.png?image=1&profile='+profile" download>Premium {{profile}}</a>
     <div v-if="app.status?.features?.premium && app.status.features.recovery" class="retry-options">
      <label v-if="retry.level==='Pass'">Профиль повтора
       <select v-model="retryProfile" :disabled="saving||running">
        <option value="balanced">Balanced</option><option value="gentle">Gentle</option>
       </select>
      </label>
      <button v-if="retry.level==='Pass'" :disabled="saving||running||retry.premium?.includes(retryProfile)" @click="improveRetry(r.file,retry.n)">Улучшить повтор {{retry.n}}</button>
      <button :disabled="saving" :aria-pressed="preferred.get(id+'/'+r.file)==='retry-'+retry.n" @click="choose(r.file,'retry-'+retry.n)">Выбрать повтор {{retry.n}}</button>
      <button v-for="profile of retry.premium" :key="profile" :disabled="saving" :aria-pressed="preferred.get(id+'/'+r.file)==='retry-'+retry.n+'-'+profile" @click="choose(r.file,'retry-'+retry.n+'-'+profile)">Выбрать Premium {{profile}}</button>
      <button :disabled="saving" @click="choose(r.file,'original')">Вернуть оригинал</button>
     </div>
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
ul{display:flex;flex-wrap:wrap;gap:2px 16px;list-style:none;padding:0;margin:4px 0;color:#c7c7d4;font-size:13px}
.Warning,.Unknown{color:#eccfa2}.Failed{color:#ffa3a3}.faces i.uncertain{border:2px dashed #ffbb55}
.faces{position:relative;width:min(100%,360px);overflow:hidden}.faces img{display:block;width:100%}.faces i{position:absolute;border:2px solid #68f4cc}
.comparison{display:grid;grid-template-columns:1fr 1fr;gap:8px}.comparison img{width:100%}
.retry-options{grid-column:1/-1;display:flex;flex-wrap:wrap;gap:8px}
.retry-options button[aria-pressed=true]{border-color:#ad8ffa}
</style>
