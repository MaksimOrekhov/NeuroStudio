<script setup lang="ts">
const paths = {
  like: "M7 10l5-7q3 0 2 4l-1 3h6q3 0 2 3l-2 7q-.3 1-2 1H7zm0 0H3v11h4",
  dislike: "M7 14l5 7q3 0 2-4l-1-3h6q3 0 2-3l-2-7q-.3-1-2-1H7zm0 0H3V3h4",
  star: "M12 2l3 6.5 7 1-5 5 1.2 7-6.2-3.4-6.2 3.4 1.2-7-5-5 7-1z",
  check: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM8 12l3 3 5-6",
  refresh: "M20 9a8.5 8.5 0 1 0 .2 6M20 4v5h-5",
  more: "M4 12h.2m7.7 0h.2m7.7 0h.2",
  download: "M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4",
  note: "M21 5v12H9l-6 4V5q0-2 2-2h14q2 0 2 2ZM7 8h10M7 12h6",
  text: "M4 6h16M4 12h16M4 18h10",
  repair: "m14 5 5 5M3 21l5-1L21 7q1-1 0-2l-2-2q-1-1-2 0L4 16Z",
  info: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 11v5m0-9v.3",
  left: "m15 5-7 7 7 7",
  right: "m9 5 7 7-7 7",
  close: "M5 5l14 14M5 19 19 5",
  fit: "M4 9V4h5m6 0h5v5m0 6v5h-5M9 20H4v-5",
  arena: "M3 5h7v14H3zM14 5h7v14h-7z",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Zm-2 5 6 6",
  plus: "M5 12h14M12 5v14",
  minus: "M5 12h14",
};
defineProps<{ name: keyof typeof paths }>();
</script>
<template>
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    :stroke-width="name === 'more' ? 3.5 : 1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path :d="paths[name]" />
  </svg>
</template>
