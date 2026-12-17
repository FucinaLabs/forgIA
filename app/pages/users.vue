<script setup lang="ts">
const { tx } = useAppLocale();
useHead({ title: () => tx("Utenti · ForgIA") });
</script>

<template>
  <section><AppPageHeading :title="tx('Utenti')" /><UsersManager /></section>
</template>
