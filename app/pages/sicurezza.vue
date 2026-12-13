<script setup lang="ts">
const { tx } = useAppLocale();
useHead({
  get title() {
    return tx("Sicurezza personale · ForgIA");
  },
});
</script>

<template><SecurityAccount /></template>
