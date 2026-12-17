<script setup lang="ts">
const { tx } = useAppLocale();
const { items, isPending, isFetching, error, refetch, suspense } =
  useFavorites();

onServerPrefetch(async () => {
  await suspense().catch(() => undefined);
});
</script>
<template>
  <AppSection variant="framed" :aria-busy="isFetching">
    <div class="flex items-start justify-between ds-gap-compact">
      <div>
        <h2 class="ds-type-section ds-font-semibold">{{ tx("Preferiti") }}</h2>
        <p class="ds-mt-compact ds-type-body ds-text-muted">
          {{ tx("Accesso rapido a clienti e progetti fissati.") }}
        </p>
      </div>
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        class="ds-size-icon-xl ds-text-link shrink-0"
        aria-hidden="true"
      >
        <polygon
          points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"
        />
      </svg>
    </div>
    <AppNotice
      v-if="error"
      :trigger="error"
      class="ds-mt-group"
      color="error"
      :title="tx('Impossibile caricare i preferiti.')"
      :actions="[
        { label: tx('Riprova caricamento'), onClick: () => refetch() },
      ]"
    />
    <p
      v-else-if="isPending"
      role="status"
      class="ds-mt-group ds-type-body ds-text-muted"
    >
      {{ tx("Caricamento…") }}
    </p>
    <div
      v-else-if="items.length"
      class="ds-mt-group grid grid-cols-1 ds-gap-compact sm:grid-cols-2 lg:grid-cols-3"
    >
      <AppSection
        v-for="item in items"
        :key="`${item.type}:${item.id}`"
        variant="framed"
        class="flex items-start justify-between ds-gap-compact min-w-0"
      >
        <div class="flex min-w-0 flex-1 items-start ds-gap-compact">
          <UIcon
            :name="
              item.type === 'client'
                ? 'i-lucide-building-2'
                : 'i-lucide-folder-code'
            "
            class="ds-size-icon shrink-0 ds-text-link ds-mt-micro"
            aria-hidden="true"
          />
          <div class="min-w-0 flex-1">
            <NuxtLink
              :to="
                item.type === 'client'
                  ? `/clients/${item.id}`
                  : `/projects/${item.id}`
              "
              class="ds-link ds-font-medium ds-text-primary break-words"
              >{{ item.name }}</NuxtLink
            >
            <p class="ds-type-metadata ds-text-muted break-words">
              {{
                item.type === "project" && item.clientName
                  ? item.clientName
                  : tx("Cliente")
              }}
            </p>
          </div>
        </div>
        <AppFavoriteButton
          :type="item.type"
          :id="item.id"
          :name="item.name"
          size="xs"
          class="shrink-0"
        />
      </AppSection>
    </div>
    <p v-else class="ds-mt-group ds-type-body ds-text-muted">
      {{
        tx(
          "Nessun preferito salvato. Clicca la stellina su un cliente o progetto per fissarlo qui.",
        )
      }}
    </p>
  </AppSection>
</template>
