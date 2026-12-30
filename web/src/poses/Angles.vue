<script setup lang="ts">
import type { Pose, Choice } from "./core";
import { viewTitle, supports, setView } from "./core";
import Print from "./Print.vue";
import Icon from "./Icon.vue";
import { computed } from "vue";
const props = defineProps<{ pose: Pose; choice: Choice }>();
const recommended = computed(() => props.pose.views.find(v => v.id === props.pose.recommended)!);
const current = computed(() => props.pose.views.find(v => v.id === props.choice.view)!);
</script>
<template>
  <div class="ps-row">
    <strong>Ракурс</strong><small>{{ viewTitle(current) }}{{ current.id === recommended.id ? " · рекомендован" : "" }}</small><span class="ps-flex" /><button
      class="ps-ico"
      title="Рекомендуемый ракурс"
      :disabled="!supports(recommended, choice.profile, choice.mirror)"
      @click="setView(choice, recommended)"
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
      :disabled="!supports(v, choice.profile, choice.mirror)"
      @click="setView(choice, v)"
    >
      <Print :view="v" kind="thumb" />
    </button>
  </div>
</template>
