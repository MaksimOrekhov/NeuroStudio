<script setup lang="ts">
import {computed,ref} from "vue";
import type {Choice} from "../poses/core";
type Row={
 label:string;total:number;originals:number;first:number;firstRated:number;accepted:number;repeats:number;repeatSeconds:number;
 repairs:number;repairAccepted:number;additionalGenerations:number;totalSeconds:number;retry1:number;retry2:number;
 recovered:number;recoverySeconds:number;recoveryFailed:number;recoveryPending:number;recoveryCancelled:number;recoveryUnavailable:number;
 premium:number;premiumSources:number;premiumPasses:number;premiumGentle:number;premiumBalanced:number;premiumSeconds:number;
 premiumPending:number;premiumUnavailable:number;preferredOriginal:number;preferredGentle:number;preferredBalanced:number;
 preferredRetry:number;preferredRetryGentle:number;preferredRetryBalanced:number;preferenceUnavailable:number;
 best:number;x:number;defects:number;rated:number;start:string;last:string;average:number|null;median:number|null;timed:number
};
const props=defineProps<{choice?:Choice}>();
const report=ref<{all:Omit<Row,"label">;groups:Record<string,Row[]>}>(),group=ref("Модель"),error=ref(false);
const view=computed(()=>props.choice?.pose+" r"+props.choice?.revision+"/"+props.choice?.view);
const rows=computed(()=>report.value?.groups["Вид и модель"]?.filter(r=>r.label.startsWith(view.value+" · "))??[]);
const ratio=(a:number,b:number)=>b?a+"/"+b+" ("+Math.round(100*a/b)+"%)":"—";
async function refresh(e:Event){
 if(!(e.target as HTMLDetailsElement).open)return;
 error.value=false;
 try{
  const res=await fetch("/api/quality/stats");
  if(!res.ok)throw Error();
  report.value=await res.json();
 }catch{error.value=true;}
}
</script>
<template>
 <details class="qs" :class="{compact:choice}" @toggle="refresh">
  <summary>{{choice?'История ракурса':'Статистика качества'}}</summary>
  <small v-if="error">История недоступна</small>
  <small v-else-if="!report">Считаем…</small>
  <template v-else-if="choice">
   <small v-if="!rows.length">Пока нет наблюдений.</small>
   <p v-for="r in rows" :key="r.label">{{r.label}} · {{r.total}} шт. · первых {{r.first}} · повторов {{r.repeats}} · Best {{r.best}} · X {{r.x}} · дефекты {{r.defects}} · без оценки {{r.total-r.rated}} · {{r.last.slice(0,10)}}</p>
  </template>
  <template v-else>
   <div class="stats-filters">
    <select aria-label="Разрез статистики" v-model="group"><option v-for="(_,key) in report.groups" :key="key">{{key}}</option></select>
    {{report.all.start.slice(0,10)}} — {{report.all.last.slice(0,10)}} · без частных заказов и отмеченных исследований
   </div>
   <div class="scroll"><table>
    <thead><tr><th v-for="label in [group,'Исходные','Доп. генерации','Восстановлено','Premium · с','Предпочтения','Всего · с','Принято с первой среди оценённых','Оценено','Best','X','Дефекты','Среднее / медиана · с','Ремонт · принято']" :key="label">{{label}}</th></tr></thead>
    <tbody><tr v-for="r of [{...report.all,label:'Все'},...report.groups[group]??[]]" :key="r.label">
     <td>{{r.label}}</td><td>{{r.originals}}</td>
     <td>{{r.additionalGenerations}}<small>Повторы {{r.repeats}} · {{Math.round(r.repeatSeconds)}} с</small><small>Retry 1 / 2 · {{r.retry1}} / {{r.retry2}}</small></td>
     <td>{{r.recovered}} · {{Math.round(r.recoverySeconds)}} с<small>Без успеха {{r.recoveryFailed}} · отменено {{r.recoveryCancelled}}</small>
      <small v-if="r.recoveryPending||r.recoveryUnavailable">Не завершено {{r.recoveryPending}} · нет данных {{r.recoveryUnavailable}}</small></td>
     <td>{{r.premiumPasses}} · {{Math.round(r.premiumSeconds)}}<small>Gentle {{r.premiumGentle}} / Balanced {{r.premiumBalanced}}</small>
      <small>Улучшено {{r.premiumSources}} · исходных кадров {{r.premium}}</small>
      <small v-if="r.premiumPending||r.premiumUnavailable">В работе {{r.premiumPending}} · нет данных {{r.premiumUnavailable}}</small></td>
     <td>Оригинал {{r.preferredOriginal}} · G {{r.preferredGentle}} · B {{r.preferredBalanced}}
      <small>Retry {{r.preferredRetry}} · G {{r.preferredRetryGentle}} · B {{r.preferredRetryBalanced}}</small>
      <small v-if="r.preferenceUnavailable">Не подтверждено {{r.preferenceUnavailable}}</small></td>
     <td>{{Math.round(r.totalSeconds)}}</td>
     <td>{{ratio(r.accepted,r.firstRated)}}<small>Оценено {{r.firstRated}} из {{r.first}}</small></td>
     <td>{{ratio(r.rated,r.total)}}</td><td>{{r.best}}</td><td>{{r.x}}</td><td>{{r.defects}}</td>
     <td>{{r.average?.toFixed(1)??'—'}} / {{r.median?.toFixed(1)??'—'}}<small>n={{r.timed}}</small></td>
     <td>{{r.repairs}} · {{r.repairAccepted}}</td>
    </tr></tbody>
   </table></div>
   <p>Принято — отмечено «Нравится» или X. Первый вариант считается один раз на сцену. Без оценки — неизвестно. Дефекты учитываются по тегам. Малые выборки не дают надёжного сравнения.</p>
   <p>Дополнительные генерации включают повторы, ремонт и завершённые Retry. Восстановление засчитывается один раз при Pass. Для Premium считаются проходы и уникальные улучшенные изображения. G — Gentle, B — Balanced. Время суммируется по сохранённым длительностям завершённых операций.</p>
  </template>
 </details>
</template>
<style scoped>
.qs{padding:12px 16px;margin:12px 0;background:#191923;border:1px solid #343443;border-radius:12px;color:#dddcea;line-height:1.55;font-size:14px;min-width:0}
.compact{font-size:13px;padding:0;border:none;background:none;overflow-wrap:anywhere;margin:0}
summary{cursor:pointer;color:#d4beff}
.stats-filters{margin:12px 0;display:flex;align-items:center;gap:14px;flex-wrap:wrap}
.scroll{overflow:auto;max-height:47vh}
table{width:100%;text-align:left;border-collapse:collapse;font-variant-numeric:tabular-nums}
th,td{padding:10px;border-bottom:1px solid #363640}
th{position:sticky;top:0;background:#262532}
td{white-space:nowrap}small,p{display:block;color:#b9b8cb}
</style>
