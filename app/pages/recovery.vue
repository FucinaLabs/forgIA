<script setup lang="ts">
const { tx } = useAppLocale();
useHead({
  get title() {
    return tx("Recupero accesso · ForgIA");
  },
});
</script>

<template>
  <div class="mx-auto w-full ds-dialog-narrow">
    <IdentityRecoveryForm />
  </div>
</template>
