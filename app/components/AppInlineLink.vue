<script setup lang="ts">
withDefaults(defineProps<{ href?: string; tone?: "muted" | "link" }>(), {
  tone: "muted",
});
</script>

<template>
  <a
    v-if="href"
    :href="href"
    class="ds-link ds-inline-link"
    :class="tone === 'muted' ? 'ds-text-muted' : 'ds-text-link'"
    ><slot
  /></a>
  <UButton
    v-else
    color="neutral"
    variant="link"
    class="ds-inline-link"
    :class="tone === 'muted' ? 'ds-text-muted' : 'ds-text-link'"
    ><slot
  /></UButton>
</template>
