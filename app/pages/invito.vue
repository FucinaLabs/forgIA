<script setup lang="ts">
const { tx } = useAppLocale();
useHead({
  get title() {
    return tx("Invito · ForgIA");
  },
});
</script>

<template>
  <section class="mx-auto max-w-lg"><IdentityInvitationForm /></section>
</template>
