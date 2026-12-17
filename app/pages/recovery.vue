<script setup lang="ts">
const { tx } = useAppLocale();
useHead({
  get title() {
    return tx("Recupero accesso · ForgIA");
  },
});
</script>

<template>
  <UCard class="mx-auto w-full ds-dialog-narrow">
    <IdentityRecoveryForm />
  </UCard>
</template>
