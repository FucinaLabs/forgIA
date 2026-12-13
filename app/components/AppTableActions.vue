<script setup lang="ts">
import type { DropdownMenuItem } from "@nuxt/ui";
defineProps<{ items: DropdownMenuItem[]; disabled?: boolean }>();
</script>
<template>
  <div class="flex flex-wrap items-center ds-gap-micro">
    <AppIconAction
      v-for="(item, index) in items"
      :key="index"
      :icon="item.icon || 'i-lucide-pencil'"
      :disabled="disabled || item.disabled"
      :color="item.color || 'neutral'"
      @click="item.onSelect?.($event)"
      >{{ item.label }}</AppIconAction
    >
  </div>
</template>
