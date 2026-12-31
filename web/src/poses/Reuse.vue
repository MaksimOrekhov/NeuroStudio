<script setup lang="ts">
import {computed} from "vue";
import type {Collection,Frame} from "../api";
import {form,go,order,openRegen} from "../store";
import {pack,saved,studio,openSeries,openGallery,compose} from "./state";
import {copy,blank,assign,title,profiles,resolve,upgrade} from "./core";
import {defaultForm} from "../request";
import Print from "./Print.vue";
const props=defineProps<{c:Collection;f:Frame}>();
const shot=computed(()=>props.f.poseControl);
const choice=computed(()=>{
 const s=shot.value;
 if(!s)return;
 const c=copy(s.scene.choice);
 upgrade(pack.value,c);
 const item=resolve(pack.value,c);
 if(item?.v.files[s.method]!==s.sourceSha+".png")return;
 return {...item!,c};
});
function star(){
 const c=choice.value!.c;
 if(!saved.stars.includes(c.pose))saved.stars.push(c.pose);
 saved.views={...saved.views,[c.pose]:copy(c)};
}
function prepare(mode:string){
 const item=choice.value;
 if(!item||studio.conflict||order.active)return;
 if(mode==="view"){
  studio.gallery=true;studio.selection=copy(item.c);go("poses");return;
 }
 if(!window.confirm("Подготовить один кадр? Бриф и параметры создания будут заменены. Серия изменится только после применения."))return;
 const {c,f}=props;
 const defaults=defaultForm();
 const profile=item.c.profile;
 const original=c.generation?.composition?.[f.frame-1];
 Object.assign(form,{theme:c.generation?.theme??form.theme,contentMode:"character",frames:1,collections:1,variations:1,
  modelMode:"only:"+f.model,poseMode:"free",depthMode:"off",global:defaults.global,scenes:defaults.scenes,
  collectionFormat:c.collectionFormat??form.collectionFormat,
  resolutionProfile:profile==="mobile"?"wallpaper":profile==="desktop"?"desktop":"standard"});
 if(original)Object.assign(form.scenes[0],original);
 saved.profile=profile;saved.method=shot.value!.method;
 const d=blank(1);
 d.generation=saved.draft.generation;
 assign(d,d.scenes[0].id,item.c);
 openSeries();studio.work=d;studio.active=d.scenes[0].id;
 if(mode==="angle")compose();
 if(mode==="pose")openGallery();
}
</script>
<template>
 <details v-if="shot" class="reuse">
  <summary>{{choice?title(choice.p):shot.scene.choice.pose}} · {{shot.method.toUpperCase()}} · {{shot.scene.choice.view}}</summary>
  <div v-if="choice" class="mini" :style="{aspectRatio:profiles[choice.c.profile].control.join('/')}"><Print :view="choice.v" :choice="choice.c" kind="full"/></div>
  <p>{{f.model}} · {{shot.scene.origin??shot.mode}} · {{shot.scene.choice.pack}} v{{shot.scene.choice.version}} · r{{shot.scene.choice.revision}}</p>
  <p>{{shot.size.join(' × ')}} · {{Math.round(shot.scene.choice.zoom*100)}}% · x {{shot.scene.choice.x.toFixed(2)}} · y {{shot.scene.choice.y.toFixed(2)}} · {{shot.scene.choice.mirror?'отражение':'прямой вид'}}</p>
  <template v-if="choice">
   <button :disabled="studio.conflict" @click="star">{{saved.views?.[choice.c.pose]?.view===choice.c.view?'★ В избранном':'☆ В избранное'}}</button>
   <button @click="prepare('view')">В Pose Studio</button>
   <button v-for="(label,key) in {reuse:'Использовать позу',angle:'Сменить ракурс',pose:'Сменить позу'}" :key="key" :disabled="studio.conflict||order.active||c.privateSource" @click="prepare(key)">{{label}}</button>
   <p>Новый план может изменить лицо и одежду. Сверьте композицию с брифом.</p>
  </template>
  <p v-else>Восстановите исходную ревизию пакета или выберите замену в Pose Studio.</p>
  <button v-if="!f.repair" @click="openRegen(c,f.frame,f.variant)">Повторить · параметры</button>
 </details>
 <small v-else>Без данных 3D-позы</small>
</template>
<style scoped>
.reuse{font-size:14px;line-height:1.55;overflow-wrap:anywhere;padding:8px 0}
summary{cursor:pointer;color:#c5afff}
.mini{width:120px;position:relative;overflow:hidden;background:#191720;margin:8px auto;border-radius:12px}
button{color:#ede8ff;background:#332e43;border-radius:8px;margin:3px;padding:7px;cursor:pointer}
.mini :deep(img){position:absolute;max-width:none;object-fit:contain}
button:disabled{opacity:.5}
</style>
