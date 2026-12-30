<script setup lang="ts">
import type { Pose, Choice } from "./core";
import { viewTitle } from "./core";
import Print from "./Print.vue";
import Icon from "./Icon.vue";
defineProps<{ pose: Pose; choice: Choice }>();
</script>
<template>
  <div class="ps-row">
    <strong>Ракурс</strong><span class="ps-flex" /><button
      class="ps-ico"
      title="Рекомендуемый ракурс"
      @click="choice.view = pose.recommended"
    >
      <Icon name="reset" />
    </button>
  </div>
  <div class="ps-angles">
    <button
      v-for="v in pose.views"
      :key="v.id"
      class="ps-tile"
      :aria-pressed="choice.view === v.id"
      :aria-label="viewTitle(v)"
      :title="viewTitle(v)"
      :disabled="!v.formats.includes(choice.profile) || (choice.mirror && !v.mirror)"
      @click="choice.view = v.id"
    >
      <Print :view="v" kind="thumb" />
    </button>
  </div>
</template>
