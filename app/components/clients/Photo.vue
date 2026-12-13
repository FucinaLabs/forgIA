<script setup lang="ts">
defineProps<{
  id: string;
  name: string;
  hasPhoto: boolean;
  revision: number;
}>();
</script>
<template><AppResourceLogo v-bind="$props" kind="clients" /></template>
