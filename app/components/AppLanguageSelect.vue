<script setup lang="ts">
import { localeOptions } from "#shared/i18n/messages";
const { locale, tx } = useAppLocale();
</script>
<template>
  <AppSelectMenu
    v-model="locale"
    :aria-label="tx('Lingua')"
    :items="localeOptions"
    class="ds-w-compact-picker ds-min-w-compact-picker shrink-0"
  />
</template>
