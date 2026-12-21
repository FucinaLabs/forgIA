<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { clientListOptions } from "~/queries/clients";
import { projectListOptions } from "~/queries/projects";
const props = defineProps<{ kind: "clients" | "projects" }>();
const { tx } = useAppLocale();
const scope = useOrganizationScope();
const request = useOrganizationFetch();
const input = { state: "active" as const, q: "", page: 1 };
// Each mounted panel uses its resource's authorized list and canonical cache.
const query =
  props.kind === "clients"
    ? useQuery(clientListOptions(scope, input, request))
    : useQuery(projectListOptions(scope, input, request));
const { data, error, isPending, isFetching, refetch, suspense } = query;
onServerPrefetch(async () => {
  await suspense().catch(() => undefined);
});
const path = computed(
  () => ({ clients: "/clients", projects: "/projects" })[props.kind],
);
const title = computed(
  () =>
    ({
      clients: tx("Clienti"),
      projects: tx("Progetti attivi"),
    })[props.kind],
);
const icon = computed(
  () =>
    ({
      clients: "i-lucide-building-2",
      projects: "i-lucide-folder-code",
    })[props.kind],
);
</script>
<template>
  <AppSection
    variant="framed"
    :aria-busy="isFetching"
    class="flex h-full flex-col"
  >
    <div class="flex items-start justify-between ds-gap-compact">
      <div>
        <h2 class="ds-type-section ds-font-semibold">{{ title }}</h2>
        <p class="ds-mt-compact ds-type-title ds-font-semibold tabular-nums">
          {{ error ? "—" : (data?.total ?? "—") }}
        </p>
      </div>
      <UIcon
        :name="icon"
        class="ds-size-icon-xl ds-text-link"
        aria-hidden="true"
      />
    </div>
    <AppNotice
      v-if="error"
      :trigger="error"
      class="ds-mt-group"
      color="error"
      :title="
        kind === 'clients'
          ? tx('Impossibile caricare i clienti.')
          : tx('Impossibile caricare i progetti.')
      "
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
    <template v-else-if="data">
      <ul v-if="data.items.length" class="ds-mt-group divide-y divide-default">
        <li v-for="item in data.items.slice(0, 6)" :key="item.id">
          <NuxtLink
            :to="`${path}/${item.id}`"
            class="ds-link flex ds-min-h-control items-center ds-gap-related ds-py-compact ds-type-body"
            ><span class="min-w-0 flex-1 break-words">{{ item.name }}</span
            ><UIcon
              name="i-lucide-arrow-up-right"
              class="ds-size-icon shrink-0 ds-text-muted"
              aria-hidden="true"
          /></NuxtLink>
        </li>
      </ul>
      <p v-else class="ds-mt-group ds-type-body ds-text-muted">
        {{ tx("Nessuna risorsa visibile.") }}
      </p>
    </template>
    <div class="mt-auto ds-pt-section">
      <UButton
        :to="path"
        color="neutral"
        variant="outline"
        trailing-icon="i-lucide-arrow-right"
        >{{ tx("Apri elenco") }}</UButton
      >
    </div>
  </AppSection>
</template>
