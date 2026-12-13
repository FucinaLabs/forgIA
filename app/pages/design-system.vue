<script setup lang="ts">
const { identity } = useIdentity();
if (identity.value?.state !== "authenticated" || !identity.value.user?.isAdmin)
  throw createError({ statusCode: 404, statusMessage: "Not found" });
const { tx } = useAppLocale();
</script>
<template>
  <section>
    <AppPageHeading :title="tx('Design System')" /><AppDesignCatalog />
  </section>
</template>
