<script setup lang="ts">
const { tx } = useAppLocale();
useHead({
  get title() {
    return tx("Profilo · ForgIA");
  },
});
const { identity } = useIdentity();
</script>

<template>
  <section>
    <AppPageHeading :title="tx('Profilo')" />
    <AccountProfileCard v-if="identity?.user" :person="identity.user" />
  </section>
</template>
