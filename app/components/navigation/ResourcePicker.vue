<script setup lang="ts">
const props = defineProps<{
  kind: "client" | "project";
  clientId?: string;
  reference?: HTMLElement;
}>();
const { tx } = useAppLocale();
const open = ref(false);
</script>
<template>
  <AppContextSwitcher
    v-model:open="open"
    :reference="reference"
    :label="kind === 'client' ? tx('Cambia cliente') : tx('Cambia progetto')"
  >
    <NavigationResourceResults
      v-if="open"
      :key="`${kind}:${clientId}`"
      :kind="kind"
      :client-id="clientId"
      @select="open = false"
    />
  </AppContextSwitcher>
</template>
