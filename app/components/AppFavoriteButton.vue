<script setup lang="ts">
import type { FavoriteResourceType } from "#shared/types/favorites";

const props = withDefaults(
  defineProps<{
    type: FavoriteResourceType;
    id: string;
    name?: string;
    size?: "xs" | "sm";
  }>(),
  {
    name: "",
    size: "sm",
  },
);

const { tx } = useAppLocale();
const { isFavorite, toggleFavorite, busy, suspense } = useFavorites();

// Render the same pressed state as the hydrated, request-scoped query.
// All buttons on the page share a single favorites request.
onServerPrefetch(async () => {
  await suspense().catch(() => undefined);
});

const hydrationReady = useHydrationReady();
const active = computed(() => isFavorite(props.type, props.id));

const label = computed(() => {
  if (props.name) {
    return active.value
      ? tx("Rimuovi {name} dai preferiti", { name: props.name })
      : tx("Aggiungi {name} ai preferiti", { name: props.name });
  }
  return active.value
    ? tx("Rimuovi dai preferiti")
    : tx("Aggiungi ai preferiti");
});
</script>
<template>
  <UButton
    color="neutral"
    variant="ghost"
    :size="size"
    square
    :disabled="!hydrationReady || busy"
    :aria-pressed="active"
    :aria-label="label"
    :title="label"
    @click.stop="toggleFavorite(type, id)"
  >
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      :fill="active ? 'currentColor' : 'none'"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      class="ds-size-icon"
      :class="{ 'ds-text-warning': active }"
      aria-hidden="true"
    >
      <polygon
        points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"
      />
    </svg>
  </UButton>
</template>
