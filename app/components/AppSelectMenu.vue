<script setup lang="ts">
import { USelectMenu } from "#components";
import type { SelectMenuItem } from "@nuxt/ui";
import { sortSelectItems } from "~/utils/select-items";
defineOptions({ inheritAttrs: false });
const props = withDefaults(
  defineProps<{
    items?: (SelectMenuItem | SelectMenuItem[])[];
    labelKey?: string;
    filterLabel?: string;
  }>(),
  { labelKey: "label" },
);
const { locale } = useAppLocale();
const sortedItems = computed(() =>
  sortSelectItems(props.items ?? [], locale.value, props.labelKey),
);
</script>
<template>
  <USelectMenu v-bind="$attrs" :items="sortedItems" :label-key="labelKey">
    <template
      v-if="filterLabel && !$slots.default"
      #default="{ modelValue, item }"
    >
      <AppSelectValue
        :model-value="modelValue"
        :item="item"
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
