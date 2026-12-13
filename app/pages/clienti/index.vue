<script setup lang="ts">
const { tx } = useAppLocale();
useHead({
  get title() {
    return tx("Clienti · ForgIA");
  },
});
</script>

<template>
  <section class="min-w-0">
    <AppPageHeading :title="tx('Clienti')" />
    <ClientsList />
  </section>
</template>
