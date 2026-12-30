<script setup lang="ts">
defineProps<{ name: string }>();
const paths: Record<string, string> = {
  all: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  favorite: "M12 21 3.8 13C-2 6 6 0 12 6c6-6 14 0 8.2 7Z",
  standing: "M14 4a2 2 0 1 1-4 0 2 2 0 1 1 4 0 M6 13l4-5h4l4 5 M10 8l1 6-2 8 M14 8l-1 6 2 8",
  chair: "M12 4a2 2 0 1 1-4 0 2 2 0 1 1 4 0 M10 8v5h7v8 M4 10v7h9 M6 17v4 M12 17v4",
  floor: "M12 4a2 2 0 1 1-4 0 2 2 0 1 1 4 0 M10 8 7 17l7-5 5 5 M10 9l5 3 M8 10l-5 7 M2 20h20",
  kneeling: "M14 4a2 2 0 1 1-4 0 2 2 0 1 1 4 0 M11 8l-3 7 8 3-10 2 M12 9l5 6",
  lying: "M22 14a2 2 0 1 1-4 0 2 2 0 1 1 4 0 M2 16l5-6 5 4 5 1 M1 19h22",
  wall: "M16 4a2 2 0 1 1-4 0 2 2 0 1 1 4 0 M21 2v20 M19 8l-7 1-3 6-6 6 M10 14l4 7 M12 9l4 4",
  motion: "M19 4a2 2 0 1 1-4 0 2 2 0 1 1 4 0 M5 10l4-4 5 2-4 6 5 2-3 6 M14 8l2 5h5 M9 15l-6 5",
  portrait: "M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0 M4 21a8 7 0 0 1 16 0",
  search: "M18 10a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0 M16 16l6 6",
  close: "M6 6l12 12M6 18 18 6",
  reset: "M4 10a8 8 0 1 1 2 8M4 4v6h6",
  lock: "M5 10h14v11H5z M8 10V7a4 4 0 0 1 8 0v3 M12 14v3",
  unlock: "M5 10h14v11H5z M8 10V7a4 4 0 0 1 8 0 M12 14v3",
  swap: "M3 7h17l-4-4 M20 17H3l4 4",
  left: "M15 5l-7 7 7 7",
  right: "M9 5l7 7-7 7",
  center: "M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0 M12 1v6M1 12h6M12 23v-6M23 12h-6",
  mirror: "M12 3v18M9 4l-7 8 7 8zM15 4l7 8-7 8z",
  adjust: "M3 7h5m4 0h9M3 17h10m4 0h4 M8 5h4v4H8z M13 15h4v4h-4z",
};
</script>
<template>
  <svg
    width="20"
    height="20"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.65"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path :d="paths[name]" />
  </svg>
</template>
