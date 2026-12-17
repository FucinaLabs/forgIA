<script setup lang="ts">
const { tx } = useAppLocale();
useHead({
  get title() {
    return tx("Accedi · ForgIA");
  },
});
</script>

<template>
  <div class="mx-auto w-full ds-dialog-narrow">
    <IdentitySignInForm />
  </div>
</template>
