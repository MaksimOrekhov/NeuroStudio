<script setup lang="ts">
import { enabled, start, finish, phase, session, summary, lastResult } from "../pilot";
import { phases, type Phase } from "../../../src/pilot";
</script>
<template>
  <div v-if="enabled" class="pilot">
    <template v-if="session">
      <select
        class="input"
        aria-label="Этап замера"
        :value="session.phase"
        @change="phase(($event.target as HTMLSelectElement).value as Phase)"
      >
        <option v-for="(label, id) in phases" :key="id" :value="id">{{ label }}</option>
      </select>
      <button class="btn sm" @click="finish">Завершить замер</button>
    </template>
    <template v-else
      ><a
        v-if="lastResult"
        class="link"
        download="pilot.json"
        :href="'data:application/json;charset=utf-8,' + encodeURIComponent(lastResult)"
        title="Скачать результат замера"
        >{{ summary }} ↓</a
      ><button class="btn sm" @click="start">Начать замер</button></template
    >
  </div>
</template>
<style scoped>
.pilot {
  display: flex;
  gap: 6px;
  align-items: center;
  font-size: 12px;
}
.pilot select {
  max-width: 145px;
  font-size: 12px;
  padding: 5px;
}
</style>
