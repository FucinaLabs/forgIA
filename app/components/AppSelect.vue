<script setup lang="ts">
import { USelect } from "#components";
import type { SelectItem } from "@nuxt/ui";
import { sortSelectItems } from "~/utils/select-items";
defineOptions({ inheritAttrs: false });
const props = withDefaults(
  defineProps<{
    items?: (SelectItem | SelectItem[])[];
    labelKey?: string;
    quiet?: boolean;
    multiple?: boolean;
    filterLabel?: string;
  }>(),
  { labelKey: "label", quiet: false, multiple: false },
);
const { locale } = useAppLocale();
const sortedItems = computed(() =>
  sortSelectItems(props.items ?? [], locale.value, props.labelKey),
);
</script>
<template>
  <USelect
    v-bind="{ ...$attrs, ...(quiet ? { variant: 'ghost', size: 'xs' } : {}) }"
    :class="quiet ? 'ds-select-quiet' : undefined"
    :multiple="multiple"
    :items="sortedItems"
    :label-key="labelKey"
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
  </USelect>
</template>
