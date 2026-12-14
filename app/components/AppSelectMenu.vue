<script setup lang="ts">
import { USelectMenu } from "#components";
import type { SelectMenuItem } from "@nuxt/ui";
import { sortSelectItems } from "~/utils/select-items";
defineOptions({ inheritAttrs: false });
const props = withDefaults(
  defineProps<{
    items?: (SelectMenuItem | SelectMenuItem[])[];
    labelKey?: string;
    valueKey?: string;
    filterLabel?: string;
    quiet?: boolean;
    multiple?: boolean;
    searchOptions?: Record<string, unknown>;
  }>(),
  { labelKey: "label", valueKey: "value", quiet: false, multiple: false },
);
const { locale } = useAppLocale();
const sortedItems = computed(() =>
  sortSelectItems(props.items ?? [], locale.value, props.labelKey),
);
</script>
<template>
  <USelectMenu
    v-bind="{
      ...$attrs,
      ...(quiet ? { variant: 'ghost', size: 'xs' } : {}),
    }"
    :class="quiet ? 'ds-select-quiet' : undefined"
    :multiple="multiple"
    :search-input="searchOptions ?? true"
    :items="sortedItems"
    :label-key="labelKey"
    :value-key="valueKey"
  >
    <template
      v-if="(multiple || filterLabel) && !$slots.default"
      #default="{ modelValue, item }"
    >
      <AppSelectValue
        :model-value="modelValue"
        :item="item"
        :multiple="multiple"
        :label-key="labelKey"
        :filter-label="filterLabel"
        :placeholder="$attrs.placeholder as string | undefined"
      />
    </template>
    <template v-for="(_, name) in $slots" #[name]="slotProps"
      ><slot :name="name" v-bind="slotProps || {}"
    /></template>
  </USelectMenu>
</template>
