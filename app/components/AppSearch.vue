<script setup lang="ts">
defineOptions({ inheritAttrs: false });
withDefaults(defineProps<{ align?: "start" | "end" | "none" }>(), {
  align: "end",
});
const attrs = useAttrs();
const model = defineModel<string>({ default: "" });
const emit = defineEmits<{ search: [value: string] }>();
const { tx } = useAppLocale();
const { value, flush } = useDebouncedValue(model);
watch(value, (query) => emit("search", query.trim()));
</script>
<template>
  <AppInput
    v-bind="$attrs"
    class="ds-search flex w-full min-w-0 sm:ds-w-search sm:max-w-full sm:flex-none"
    :class="
      align === 'start'
        ? 'sm:mr-auto'
        : align === 'end'
          ? 'sm:ml-auto'
          : undefined
    "
    v-model="model"
    type="search"
    icon="i-lucide-search"
    :maxlength="160"
    :aria-label="String(attrs['aria-label'] || tx('Cerca nella tabella'))"
    :placeholder="String(attrs.placeholder || tx('Cerca nella tabella'))"
    @keydown.enter.prevent="flush"
  />
</template>
