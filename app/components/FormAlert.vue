<script setup lang="ts">
defineOptions({ inheritAttrs: false });
defineProps<{ message?: string }>();
</script>
<template>
  <AppNotice :description="message" color="error" />
</template>
