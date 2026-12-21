<script setup lang="ts">
import { it, en } from "@nuxt/ui/locale";
const { locale, tx } = useAppLocale();
const { palette, style, density } = useAppearance();
const {
  public: { brandEmber },
} = useRuntimeConfig();
const rootStyle = computed(() =>
  [
    /^#[0-9a-fA-F]{6}$/.test(brandEmber)
      ? `--ds-brand-ember:${brandEmber}`
      : "",
    style.value,
  ]
    .filter(Boolean)
    .join(";"),
);
const notifications = useAppNotification();
const route = useRoute();
// Keep the right-hand interview editor and its bottom actions accessible.
const notificationPosition = computed(() =>
  route.query.interview ? "bottom-left" : "bottom-right",
);
const identity = useState<import("#shared/types/identity").Identity | null>(
  "identity",
);
watch(
  () =>
    `${identity.value?.organizationId || ""}:${identity.value?.user?.id || ""}`,
  () => notifications.clear(),
);
useHead(() => ({
  htmlAttrs: {
    lang: locale.value,
    "data-palette": palette.value,
    "data-density": density.value,
    style: rootStyle.value,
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
    :toaster="{ position: notificationPosition, duration: 6000, max: 3 }"
  >
    <NuxtRouteAnnouncer />
    <AppShell><NuxtPage /></AppShell>
  </UApp>
</template>
