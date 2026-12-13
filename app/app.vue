<script setup lang="ts">
import { it, en } from "@nuxt/ui/locale";
const { locale, tx } = useAppLocale();
const { palette, style, density } = useAppearance();
const notifications = useAppNotification();
const identity = useState<import("#shared/types/identity").Identity | null>(
  "identity",
);
watch(
  () => `${identity.value?.companyId || ""}:${identity.value?.user?.id || ""}`,
  () => notifications.clear(),
);
useHead(() => ({
  htmlAttrs: {
    lang: locale.value,
    "data-palette": palette.value,
    "data-density": density.value,
    style: style.value,
  },
  meta: [
    {
      name: "description",
      content: tx(
        "Interviste collaborative, requisiti e sviluppo software con AI.",
      ),
    },
  ],
}));
</script>

<template>
  <UApp
    :locale="locale === 'en' ? en : it"
    :toaster="{ position: 'bottom-right', duration: 6000, max: 3 }"
  >
    <NuxtRouteAnnouncer />
    <AppShell><NuxtPage /></AppShell>
  </UApp>
</template>
