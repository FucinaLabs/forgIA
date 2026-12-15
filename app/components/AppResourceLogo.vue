<script setup lang="ts">
const props = defineProps<{
  kind?: "clients" | "projects" | "organizations";
  id: string;
  name: string;
  hasPhoto: boolean;
  revision: number;
}>();
const request = useOrganizationFetch();
const source = ref<string>();
let controller: AbortController | undefined;
function clear() {
  if (source.value) URL.revokeObjectURL(source.value);
  source.value = undefined;
}
onMounted(() => {
  watch(
    () => [props.id, props.hasPhoto, props.revision],
    async () => {
      controller?.abort();
      controller = new AbortController();
      const current = controller;
      clear();
      if (!props.hasPhoto) return;
      try {
        const image = await request<Blob>(
          `/api/${props.kind || "clients"}/${encodeURIComponent(props.id)}/photo`,
          { responseType: "blob", signal: current.signal, retry: 0 },
        );
        if (!current.signal.aborted) source.value = URL.createObjectURL(image);
      } catch {
        /* Keep initials when the image cannot be read. */
      }
    },
    { immediate: true },
  );
});
onBeforeUnmount(() => {
  controller?.abort();
  clear();
});
</script>
<template>
  <UAvatar
    :src="source"
    :alt="name"
    :text="
      kind === 'clients'
        ? Array.from(name.trim())[0]?.toLocaleUpperCase()
        : undefined
    "
    class="shrink-0"
  />
</template>
