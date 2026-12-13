<script setup lang="ts">
const props = withDefaults(
  defineProps<{
    item?: unknown;
    modelValue?: unknown;
    labelKey?: string;
    multiple?: boolean;
    filterLabel?: string;
    placeholder?: string;
  }>(),
  { labelKey: "label", multiple: false },
);
const { tx } = useAppLocale();
const count = computed(() =>
  props.multiple && Array.isArray(props.modelValue)
    ? props.modelValue.length
    : 0,
);
const label = computed(() => {
  const item =
    props.multiple && Array.isArray(props.item) ? props.item[0] : props.item;
  const selected =
    item ??
    (props.multiple && Array.isArray(props.modelValue)
      ? props.modelValue[0]
      : props.modelValue);
  return selected != null
    ? typeof selected === "object"
      ? String((selected as Record<string, unknown>)[props.labelKey] ?? "")
      : String(selected)
    : props.placeholder || tx("Seleziona");
});
</script>
<template>
  <span class="flex min-w-0 w-full items-center text-start ds-gap-related">
    <span v-if="filterLabel" class="ds-select-filter-prefix" aria-hidden="true">
      <UIcon name="i-lucide-filter" class="ds-size-icon shrink-0" />
      {{ filterLabel }}
    </span>
    <span class="min-w-0 flex-1 truncate" :title="label">{{ label }}</span>
    <UBadge
      v-if="count > 1"
      color="neutral"
      variant="subtle"
      class="shrink-0"
      :aria-label="tx('{value0} altri selezionati', { value0: count - 1 })"
      >+{{ count - 1 }}</UBadge
    >
  </span>
</template>
