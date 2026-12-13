<script setup lang="ts">
withDefaults(
  defineProps<{
    as?: "div" | "section";
    gap?: "related" | "field" | "section" | "wide";
  }>(),
  { as: "div", gap: "section" },
);
const gaps = {
  related: "ds-gap-related",
  field: "ds-gap-field",
  section: "ds-gap-section",
  wide: "ds-gap-wide",
} as const;
</script>
<template>
  <component :is="as" class="flex min-w-0 flex-col" :class="gaps[gap]"
    ><slot
  /></component>
</template>
