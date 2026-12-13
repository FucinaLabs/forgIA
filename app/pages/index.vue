<script setup lang="ts">
const { tx } = useAppLocale();
const { identity } = useIdentity();
useHead({
  get title() {
    return tx("Panoramica · ForgIA");
  },
});
</script>
<template>
  <section>
    <AppPageHeading :title="tx('Panoramica')" />
    <div class="grid items-stretch ds-gap-section lg:grid-cols-2">
      <DashboardResources
        v-if="identity?.capabilities.includes('clients.view')"
        kind="clients"
      />
      <DashboardResources
        v-if="identity?.capabilities.includes('projects.view')"
        kind="projects"
      />
    </div>
  </section>
</template>
