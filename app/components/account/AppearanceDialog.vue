<script setup lang="ts">
const open = defineModel<boolean>("open", { default: false });
const { tx } = useAppLocale();
const { custom, saveTheme, density, palette } = useAppearance();
const colorMode = useColorMode();
</script>
<template>
  <AppModal
    v-model:open="open"
    variant="settings"
    :title="tx('Aspetto')"
    :description="
      tx('Personalizza colori, dimensioni e lingua dell’interfaccia.')
    "
  >
    <template #body>
      <AccountThemeEditor
        v-if="open"
        :initial="palette === 'custom' ? custom : null"
        :initial-density="density"
        @save="
          (theme, mode, size, colorsChanged) => {
            density = size;
            if (colorsChanged) saveTheme(theme);
            if (colorMode.value !== mode) colorMode.preference = mode;
            open = false;
          }
        "
      />
    </template>
    <template #footer>
      <UButton color="neutral" variant="outline" @click="open = false">{{
        tx("Annulla")
      }}</UButton>
      <UButton type="submit" form="appearance-form">{{
        tx("Salva tema")
      }}</UButton>
    </template>
  </AppModal>
</template>
