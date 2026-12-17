<script setup lang="ts">
const { tx } = useAppLocale();
useHead({
  get title() {
    return tx("Progetti · ForgIA");
  },
});
</script>

<template>
  <section class="min-w-0">
    <AppPageHeading :title="tx('Progetti')" /><ProjectsList />
  </section>
</template>
