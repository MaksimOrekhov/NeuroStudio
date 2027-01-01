<script setup lang="ts">
import { computed } from "vue";
import { studio, saved, manualCount, clearSeries, openSeries, setFree, target } from "./state";
import { form,app,quality } from "../store";
import { trial, activeMode, enabled, available, fill, launch, mismatch, usePrefix, notice, report } from "./state";
import { profiles } from "./core";
const total = computed(() => saved.draft.scenes.filter(s => s.choice).length);
const mode = computed(() =>
  saved.manual
    ? saved.draft.scenes.slice(0, saved.draft.count).every((s) => s.locked)
      ? "Manual"
      : "Mixed"
    : "Free",
);
</script>
<template>
  <div v-if="enabled" class="ps-block live">
    <strong>Позы</strong>
    <button class="btn" type="button" :aria-pressed="!saved.manual" @click="setFree">Free</button>
    <select v-if="form.resolutionProfile==='standard'" aria-label="Формат Pose Studio" :value="target" @change="saved.profile=($event.target as HTMLSelectElement).value as 'portrait'|'landscape';notice=''">
      <option value="portrait">X · Портрет</option><option value="landscape">X · Альбом</option>
    </select>
    <button class="btn ps-open" type="button" :disabled="studio.conflict" :aria-pressed="activeMode==='manual'" @click="openSeries">Manual · {{manualCount}}/{{saved.draft.count}}</button>
    <label v-if="app.status?.features?.research && app.status.features.refined"><input type="checkbox" v-model="trial" @change="trial && (saved.method='recommended')">Исследовательский Auto · {{available}}</label>
    <label v-if="trial && !launch.control && app.status?.features?.premium && (target==='mobile'||target==='desktop')"><input type="checkbox" v-model="quality.premium">Premium ×2 для подбора обоев</label>
    <button class="btn ps-auto" type="button" :disabled="studio.conflict || saved.draft.scenes.slice(0,Math.min(form.frames,saved.draft.count)).every(r=>r.locked)" :aria-pressed="activeMode==='auto' || activeMode==='mixed'" @click="fill">{{activeMode==='mixed' || (activeMode==='free' && saved.draft.scenes.slice(0,Math.min(form.frames,saved.draft.count)).some(r=>r.locked))?'Mixed':'Auto 3D'}} · {{available}}</button>
    <details><summary>Параметры</summary>
      <small v-if="report && (trial || activeMode==='auto' || activeMode==='mixed')">
        {{trial?'Исследовательский':'Строгий'}} Auto · {{ profiles[target].name }}.
        Ракурсов {{ report.total }}, для формата {{ report.supported }}, готовы по геометрии {{ report.ready }}.
        Поз в подборе {{ report.pool }}. Без закреплённых по кадрам {{ report.counts.join(' / ') || '—' }}.
        {{ report.previous.length ? 'Учтена прошлая серия этого формата.' : 'Нет истории этого формата.' }}
      </small>
      <select aria-label="Метод управления" :value="saved.method||'recommended'" @change="saved.method=($event.target as HTMLSelectElement).value as typeof saved.method">
        <option value="recommended">Рекомендуемый · RGB</option><option value="rgb">RGB</option><option value="outline">Outline</option>
      </select>
      <label><input type="checkbox" v-model="saved.repeats"> Разрешить повторы</label>
      <button v-if="total" type="button" class="btn" @click="clearSeries">Очистить серию</button>
    </details>
    <small v-if="trial && report?.limited && report.unique>0">Мало вариантов для разнообразия. Без закреплённых доступно {{report.unique}} поз на {{report.counts.length}} кадр(а). Возможен тот же набор в другом порядке.</small>
    <small role="status">{{notice || launch.error || launch.warning || (launch.control ? profiles[target][app.status?.features?.wallpapers && !(app.status.features.premium && quality.premium) && form.resolutionProfile!=="standard"?"output":"control"].join(" × ")+" · "+launch.control.mode : "Free · черновик сохранится")}}</small>
    <button v-if="mismatch && form.frames<saved.draft.count" class="btn" type="button" @click="usePrefix">Взять первые {{form.frames}} · остальные сохранить</button>
    <button v-if="mismatch && saved.draft.count<=4" class="btn" type="button" @click="form.frames=saved.draft.count">Установить число кадров серии · {{saved.draft.count}}</button>
  </div>
  <div v-else class="ps-block">
    <strong>Позы</strong>
    <button type="button" class="btn" :aria-pressed="!saved.manual" @click="setFree">Free</button>
    <button type="button" class="btn" disabled title="Автоподбор пока не подключён">Auto 3D</button>
    <button type="button" class="btn ps-open" :disabled="studio.conflict" :aria-pressed="saved.manual" @click="openSeries">
      {{ saved.manual ? mode + " · " + manualCount + " / " + saved.draft.count : total ? "Черновик · " + total + " из " + saved.draft.scenes.length : "Собрать серию" }}
    </button>
    <small v-if="studio.conflict">Серия изменена в другом окне. Обновите страницу.</small>
    <small v-else>{{
      saved.manual
        ? "Черновик " + profiles[target].name + " · для запуска выберите Free."
        : total ? "Позы сохранены и не участвуют в запуске." : "Manual / Mixed · черновик. Автоподбор пока недоступен."
    }}</small>
    <button v-if="total" :disabled="studio.conflict" type="button" class="btn ghost" @click="clearSeries">Очистить серию</button>
  </div>
</template>
<style scoped>
.live select {width:auto; font-size:13px; padding:5px;}
.live summary {cursor:pointer;font-size:13px}
.ps-block.live small {flex-basis:100%}
.ps-block {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
  margin: 12px 0;
}
.ps-block strong {
  margin-right: 5px;
}
.ps-block .btn {
  font-size: 14px;
  padding: 5px 12px;
}
.ps-block .btn[aria-pressed="true"] {
  color: #ded6ff;
  background: var(--accent-soft);
  border-color: var(--accent);
}
.ps-block small {
  flex: 1 0 180px;
  font-size: 12px;
  color: var(--text-2);
  line-height: 1.3;
}
</style>
