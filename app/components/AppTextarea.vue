<script setup lang="ts">
import { UTextarea } from "#components";
defineOptions({ inheritAttrs: false });
</script>
<template>
  <UTextarea v-bind="$attrs">
    <template v-for="(_, name) in $slots" #[name]="slotProps"
      ><slot :name="name" v-bind="slotProps || {}"
    /></template>
  </UTextarea>
</template>
