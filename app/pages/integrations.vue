<script setup lang="ts">
const { tx } = useAppLocale();
useHead({
  get title() {
    return tx("Integrazioni · ForgIA");
  },
});
</script>

<template>
  <section class="ds-stack-section">
    <AppPageHeading :title="tx('Integrazioni')" /><IntegrationsList />
  </section>
</template>
