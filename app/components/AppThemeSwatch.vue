<script setup lang="ts">
import { customThemeSchema } from "#shared/appearance/themes";
const props = defineProps<{ color: string }>();
const background = computed(() =>
  customThemeSchema.shape.accent.safeParse(props.color),
);
</script>
<template>
  <span
    class="ds-swatch"
    :style="{ background: background.success ? background.data : undefined }"
    aria-hidden="true"
  />
</template>
