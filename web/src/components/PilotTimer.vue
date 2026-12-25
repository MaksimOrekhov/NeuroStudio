<script setup lang="ts">
import { ref } from "vue";
import {
  resume,
  manual,
  externalSeconds,
  confirmGithub,
  enabled,
  start,
  finish,
  phase,
  session,
  summary,
  lastResult,
} from "../pilot";
import { phases, type Phase } from "../../../src/pilot";
const seconds = ref(0);
</script>
<template>
  <div v-if="enabled" class="pilot">
    <template v-if="session">
      <select
        class="input"
        aria-label="Этап замера"
        :value="manual ? 'pause' : session.phase"
        @change="phase(($event.target as HTMLSelectElement).value as Phase)"
      >
        <option
          v-for="(label, id) in phases"
          :key="id"
          :value="id"
          :disabled="id === 'github'"
        >
          {{ label }}
        </option>
      </select>
      <button v-if="manual" class="btn sm" @click="resume">Продолжить</button>
      <button v-else class="btn sm" @click="phase('pause')">Пауза</button>
      <button class="btn sm" @click="finish">Завершить замер</button>
    </template>
    <template v-else
      ><a
        v-if="lastResult"
        class="link"
        download="pilot.json"
        :href="
          'data:application/json;charset=utf-8,' +
          encodeURIComponent(lastResult)
        "
        title="Скачать результат замера"
        >{{ summary }} ↓</a
      >
      <details v-if="externalSeconds">
        <summary>GitHub · интервал {{ externalSeconds }} с</summary>
        <form @submit.prevent="confirmGithub(seconds)">
          <label
            >Работа без ожидания, с
            <input
              v-model.number="seconds"
              type="number"
              step="0.1"
              min="0"
              :max="externalSeconds"
              required
          /></label>
          <button class="btn sm">Подтвердить</button>
        </form>
      </details>
      <button
        class="btn sm"
        @click="
          seconds = 0;
          start();
        "
      >
        Начать замер
      </button></template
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
details {
  position: relative;
  cursor: pointer;
}
form {
  position: absolute;
  top: 100%;
  z-index: 20;
  background: #20212b;
  padding: 12px;
  width: 215px;
}
input {
  width: 75px;
}
.pilot select {
  max-width: 145px;
  font-size: 12px;
  padding: 5px;
}
</style>
