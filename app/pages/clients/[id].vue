<script setup lang="ts">
const route = useRoute();
const id = computed(() => String(route.params.id));
</script>

<template>
  <section class="min-w-0"><ClientsDetail :key="id" :id="id" /></section>
</template>
