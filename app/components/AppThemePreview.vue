<script setup lang="ts">
import {
  themeVariables,
  customThemeSchema,
  type CustomTheme,
} from "#shared/appearance/themes";
import {
  densityVariables,
  type InterfaceDensity,
} from "#shared/appearance/density";
const props = defineProps<{ theme: CustomTheme; density: InterfaceDensity }>();
const { tx } = useAppLocale();
const variables = computed<Record<string, string>>(() => ({
  ...themeVariables(customThemeSchema.parse(props.theme)),
  ...densityVariables(props.density),
  "--ds-control-height": "var(--ds-control)",
}));
const adjusted = computed(
  () =>
    variables.value["--forgia-link"] !== props.theme.accent ||
    variables.value["--forgia-selected"] !== props.theme.selected,
);
</script>
<template>
  <div
    class="ds-preview ds-stack-field"
    :style="variables"
    :data-ds-density="density"
  >
    <div class="ds-theme-preview-layout">
      <div class="ds-preview-nav ds-stack-field ds-type-metadata">
        <p class="ds-font-semibold">ForgIA</p>
        <p class="ds-preview-selected">{{ tx("Panoramica") }}</p>
        <p>{{ tx("Progetti") }}</p>
        <p>{{ tx("Integrazioni") }}</p>
      </div>
      <div class="ds-theme-preview-main ds-stack-section">
        <h3 class="ds-type-section ds-font-semibold">{{ tx("Panoramica") }}</h3>
        <div class="grid grid-cols-1 ds-gap-related sm:grid-cols-2">
          <div class="ds-theme-preview-stat ds-stack-related">
            <p class="ds-type-metadata">{{ tx("Clienti") }}</p>
            <p class="ds-type-section ds-font-semibold">3</p>
          </div>
          <div class="ds-theme-preview-stat ds-stack-related">
            <p class="ds-type-metadata">{{ tx("Progetti attivi") }}</p>
            <p class="ds-type-section ds-font-semibold">1</p>
          </div>
        </div>
      </div>
    </div>
    <p v-if="adjusted" class="ds-type-metadata ds-text-muted">
      {{
        tx(
          "Link e selezione sono adattati per garantire leggibilità. I colori salvati restano invariati.",
        )
      }}
    </p>
  </div>
</template>
