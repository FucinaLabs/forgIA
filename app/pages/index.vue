<script setup lang="ts">
const { tx } = useAppLocale();
const { identity } = useIdentity();
useHead({
  get title() {
    return tx("Dashboard · ForgIA");
  },
});
</script>
<template>
  <section>
    <AppPageHeading :title="tx('Dashboard')" />
    <div class="flex min-w-0 flex-col ds-gap-section">
      <DashboardFavorites />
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
    </div>
  </section>
</template>
