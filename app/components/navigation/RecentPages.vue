<script setup lang="ts">
import type { DropdownMenuItem } from "@nuxt/ui";

const { tx } = useAppLocale();
const { designUi } = useDesignSystem();
const { items, goBack, goForward } = useRecentPages();
const route = useRoute();

const currentTo = computed(() => `${route.path}${route.hash || ""}`);

useAltShortcuts({
  onKey: {
    ArrowLeft: () => {
      void goBack();
    },
    ArrowRight: () => {
      void goForward();
    },
  },
});

const menuItems = computed<DropdownMenuItem[][]>(() => [
  [{ type: "label", label: tx("Pagine recenti") }],
  items.value.length
    ? items.value.map((item) => ({
        label: item.label,
        icon: item.icon,
        to: item.to,
        trailingIcon:
          item.to === currentTo.value ? "i-lucide-check" : undefined,
      }))
    : [{ label: tx("Nessuna pagina recente"), disabled: true }],
]);
</script>

<template>
  <UDropdownMenu
    :items="menuItems"
    :content="{ align: 'start' }"
    :ui="designUi.menu"
  >
    <UButton
      color="neutral"
      variant="outline"
      size="sm"
      square
      :aria-label="tx('Pagine recenti')"
      :title="tx('Pagine recenti')"
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        class="ds-size-icon"
        aria-hidden="true"
      >
        <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
        <path d="M3 3v5h5" />
        <path d="M12 7v5l4 2" />
      </svg>
    </UButton>
  </UDropdownMenu>
</template>
