<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import type { DropdownMenuItem } from "@nuxt/ui";
import { aiOptions } from "~/queries/ai";
import {
  aiLabels,
  selectableAiModels,
  subscriptionProviderSchema,
  type AiConnection,
  type ApiKeyProvider,
  type SubscriptionProvider,
} from "#shared/schemas/ai";
import {
  ticketingSystemSchema,
  type TicketingSystem,
} from "#shared/schemas/ticketing";
import { formatActionError } from "~/utils/errors";
import {
  ticketingServices,
  ticketingLabels,
  type TicketingProviderId,
} from "#shared/ticketing/providers";
import { readEnumParam, readStringParam } from "~/utils/url-filters";
const { tx, localizedSchema } = useAppLocale();
const route = useRoute();
const { identity } = useIdentity();
const manages = computed(
  () =>
    identity.value?.capabilities.includes("ticketing.systems.manage") ||
    identity.value?.user?.isAdmin,
);
const systems = useTicketingSystems();
const request = useOrganizationFetch();
const scope = useOrganizationScope();
const { $queryClient } = useNuxtApp();
const ai = useQuery(aiOptions(request, scope));
const aiDialogs = ref<{
  start: (provider: SubscriptionProvider) => Promise<void>;
  openKey: (provider: ApiKeyProvider) => void;
  openOpenAi: () => void;
  configure: (row: AiConnection) => void;
  remove: (row: AiConnection) => void;
  busy: boolean;
} | null>(null);
const rows = computed(() => [
  ...(!systems.error.value ? systems.data.value?.items || [] : []).map(
    (item) => ({
      id: item.id,
      name: item.name,
      category: tx("Ticketing"),
      service: ticketingServices[item.provider].name,
      url: item.url,
      connections: item.connections,
      model: "",
      isDefault: null,
      hasCredential: item.hasCredential,
      ticketing: item,
      ai: null,
    }),
  ),
  ...(!ai.error.value ? ai.data.value?.items || [] : []).map((item) => ({
    id: `ai:${item.provider}`,
    name: aiLabels[item.provider],
    category: tx("AI"),
    service: aiLabels[item.provider],
    url: "",
    connections: null,
    model:
      selectableAiModels(item).find((model) => model.id === item.model)?.name ||
      tx("Da configurare"),
    isDefault: item.isDefault,
    hasCredential: true,
    ticketing: null,
    ai: item,
  })),
]);
const initialIntegrationQuery = readStringParam(route.query, "q");
const category = ref<"all" | "ticketing" | "ai">(
  readEnumParam(route.query, "category", ["all", "ticketing", "ai"], "all"),
);
const search = ref(initialIntegrationQuery);
const searchQuery = ref(initialIntegrationQuery);
const filteredRows = computed(() =>
  rows.value.filter(
    (row) =>
      (category.value === "all" ||
        (category.value === "ticketing" ? !!row.ticketing : !!row.ai)) &&
      (!searchQuery.value.trim() ||
        `${row.name} ${row.service} ${row.category} ${row.url} ${row.model}`
          .toLocaleLowerCase()
          .includes(searchQuery.value.trim().toLocaleLowerCase())),
  ),
);
const view = ref<"table" | "cards">(
  readEnumParam(route.query, "view", ["table", "cards"], "table"),
);
const { syncToUrl } = useUrlQuerySync(() => ({
  category: category.value === "all" ? undefined : category.value,
  q: searchQuery.value.trim() || undefined,
  view: view.value === "table" ? undefined : view.value,
}));
watch([category, searchQuery, view], () => {
  syncToUrl();
});
type IntegrationRow = (typeof rows.value)[number];
function rowActions(row: IntegrationRow): DropdownMenuItem[] {
  if (row.ai) {
    const account = row.ai;
    return [
      {
        label: tx("Scegli modello"),
        icon: "i-lucide-pencil",
        onSelect: () => aiDialogs.value?.configure(account),
      },
      {
        label: tx("Ricollega account"),
        icon: "i-lucide-log-in",
        onSelect: () => {
          if (subscriptionProviderSchema.safeParse(account.provider).success)
            void aiDialogs.value?.start(
              account.provider as SubscriptionProvider,
            );
          else aiDialogs.value?.openKey(account.provider as ApiKeyProvider);
        },
      },
      {
        label: tx("Scollega"),
        icon: "i-lucide-unlink",
        onSelect: () => aiDialogs.value?.remove(account),
      },
    ];
  }
  const system = row.ticketing;
  return [
    {
      label:
        system.provider === "jira"
          ? tx(
              system.hasCredential
                ? "Ricollega account Jira"
                : "Collega account Jira",
            )
          : system.hasCredential
            ? tx("Sostituisci chiave personale")
            : tx("Collega chiave personale"),
      icon: "i-lucide-key-round",
      onSelect: () => credential(system),
    },
    {
      label: tx(
        system.provider === "jira"
          ? "Scollega account Jira"
          : "Rimuovi chiave personale",
      ),
      icon: "i-lucide-key-square",
      disabled: !system.hasCredential,
      onSelect: () => {
        target.value = system;
        removing.value = "credential";
      },
    },
    ...(manages.value
      ? [
          {
            label: tx("Rimuovi sistema"),
            icon: "i-lucide-unplug",
            disabled: system.connections > 0,
            onSelect: () => {
              target.value = system;
              removing.value = "system" as const;
            },
          },
        ]
      : []),
  ];
}

const action = useAction();
const busy = action.busy;
const open = ref(false);
const credentialOpen = ref(false);
const target = ref<TicketingSystem | null>(null);
const selectedProjects = ref<TicketingSystem | null>(null);

const removing = ref<"system" | "credential" | null>(null);
const state = reactive({
  name: "",
  provider: "redmine" as TicketingProviderId,
  url: "",
});
watch(open, (value) => {
  if (!value) {
    action.error.value = "";
    state.name = "";
    state.provider = "redmine";
    state.url = "";
  }
});
watch([credentialOpen, removing], ([cred, rem]) => {
  if (!cred && !rem) action.error.value = "";
});
const notice = useAppNotification();
async function add() {
  await action.run(async () => {
    const created = await request<{ id: string }>("/api/ticketing/systems", {
      method: "POST",
      body: state,
      retry: 0,
    });
    open.value = false;
    if (state.provider === "jira") {
      target.value = {
        ...state,
        id: created.id,
        revision: 0,
        hasCredential: false,
        connections: 0,
      };
      credentialOpen.value = true;
    }
    Object.assign(state, { name: "", provider: "redmine", url: "" });
    await $queryClient.invalidateQueries({ queryKey: ["ticketing", scope] });
    notice.show({
      title: tx("Sistema di ticketing configurato."),
      color: "success",
    });
  });
}
function credential(row: TicketingSystem) {
  target.value = row;
  credentialOpen.value = true;
}
function formatUrl(value: string) {
  try {
    const parsed = new URL(value);
    const path = parsed.pathname.replace(/\/+$/, "");
    return `${parsed.host}${path}`;
  } catch {
    return value;
  }
}
async function remove() {
  await action.run(async () => {
    await request(`/api/ticketing/systems/${target.value!.id}`, {
      method: "POST",
      body: {
        action:
          removing.value === "credential" ? "remove-credential" : "delete",
      },
      retry: 0,
    });
    removing.value = null;
    await $queryClient.invalidateQueries({ queryKey: ["ticketing", scope] });
    notice.show({ title: tx("Collegamento rimosso."), color: "success" });
  });
}
</script>
<template>
  <div class="flex min-w-0 flex-col ds-gap-section">
    <ClientOnly
      ><Teleport to="#section-actions"
        ><AppFormActions
          ><IntegrationsServiceMenu
            :ticketing="!!manages"
            include-ai
            :disabled="busy || aiDialogs?.busy"
            @ai="(provider) => aiDialogs?.start(provider)"
            @ai-key="(provider) => aiDialogs?.openKey(provider)"
            @ai-open-ai="aiDialogs?.openOpenAi()"
            @select="
              (provider) => {
                state.provider = provider;
                state.url = provider === 'github' ? 'https://github.com' : '';
                open = true;
              }
            " /></AppFormActions></Teleport
    ></ClientOnly>
    <AppSection variant="framed" class="ds-stack-section">
      <AppNotice color="error" :description="action.error.value" /><AppNotice
        v-if="systems.error.value"
        :title="formatActionError(systems.error.value)"
        color="error"
      />
      <AppNotice
        v-if="ai.error.value"
        :trigger="ai.error.value"
        :title="formatActionError(ai.error.value)"
        color="error"
      />
      <AppToolbar>
        <UTabs
          v-model="category"
          :content="false"
          :aria-label="tx('Categoria')"
          :items="[
            {
              label: tx('Tutti'),
              value: 'all',
              badge:
                !systems.error.value &&
                !ai.error.value &&
                systems.data.value &&
                ai.data.value
                  ? rows.length
                  : undefined,
            },
            {
              label: tx('Ticketing'),
              value: 'ticketing',
              badge: !systems.error.value
                ? systems.data.value?.items.length
                : undefined,
            },
            {
              label: tx('AI'),
              value: 'ai',
              badge: !ai.error.value ? ai.data.value?.items.length : undefined,
            },
          ]"
        />
        <div
          class="flex w-full min-w-0 items-center justify-end ds-gap-related sm:ml-auto sm:w-auto"
        >
          <AppSearch
            v-model="search"
            align="none"
            :aria-label="tx('Cerca integrazioni')"
            :placeholder="tx('Cerca nella tabella')"
            class="flex-1 sm:flex-none"
            @search="searchQuery = $event"
          />
          <UButton
            type="button"
            color="neutral"
            variant="outline"
            :icon="view === 'table' ? 'i-lucide-layout-grid' : 'i-lucide-list'"
            :aria-label="
              view === 'table' ? tx('Mostra a schede') : tx('Mostra tabella')
            "
            class="shrink-0"
            @click="view = view === 'table' ? 'cards' : 'table'"
          />
        </div>
      </AppToolbar>
      <AppDataTable
        v-if="view === 'table'"
        fixed
        :search="false"
        :data="filteredRows"
        :loading="systems.isFetching.value || ai.isFetching.value"
        :aria-label="tx('Integrazioni')"
        :columns="[
          {
            id: 'name',
            accessorFn: (row: IntegrationRow) => `${row.name} ${row.service}`,
            header: tx('Integrazione'),
            meta: { class: { th: 'ds-column-integration' } },
          },
          {
            accessorKey: 'category',
            header: tx('Categoria'),
            meta: { class: { th: 'ds-column-category' } },
          },
          {
            id: 'configuration',
            accessorFn: (row: IntegrationRow) =>
              row.ticketing
                ? `${row.url} ${row.connections} ${tx(row.connections === 1 ? 'progetto associato' : 'progetti associati')}`
                : `${row.model} ${row.isDefault ? tx('Modello predefinito') : ''}`,
            header: tx('Configurazione'),
            meta: { class: { th: 'ds-column-configuration' } },
          },
          {
            id: 'credential',
            header: tx('Collegamento personale'),
            meta: { class: { th: 'ds-column-status' } },
          },
          {
            id: 'actions',
            header: tx('Azioni'),
            meta: { class: { th: 'ds-column-actions' } },
          },
        ]"
      >
        <template #configuration-cell="{ row }">
          <div v-if="row.original.ticketing" class="min-w-0 ds-stack-micro">
            <div>
              <AppInlineLink
                :href="row.original.url"
                tone="link"
                :title="row.original.url"
                target="_blank"
                rel="noopener noreferrer"
                class="break-all"
                >{{ formatUrl(row.original.url) }}</AppInlineLink
              >
            </div>
            <div>
              <AppInlineLink
                v-if="row.original.connections > 0"
                class="ds-type-metadata text-left whitespace-normal"
                :aria-label="`${tx('Progetti')} · ${row.original.name}: ${row.original.connections}`"
                @click="selectedProjects = row.original.ticketing"
                >{{ row.original.connections }}
                {{
                  tx(
                    row.original.connections === 1
                      ? "progetto associato"
                      : "progetti associati",
                  )
                }}</AppInlineLink
              >
              <div v-else class="ds-type-metadata ds-text-muted">
                {{ row.original.connections }} {{ tx("progetti associati") }}
              </div>
            </div>
          </div>
          <div v-else class="min-w-0 ds-stack-micro">
            <div class="ds-text-primary break-words">
              {{ row.original.model }}
            </div>
            <div
              v-if="row.original.isDefault"
              class="flex items-center ds-gap-micro ds-type-metadata ds-text-muted"
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 24 24"
                fill="currentColor"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                class="ds-size-icon-small shrink-0 ds-text-warning"
                aria-hidden="true"
              >
                <polygon
                  points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"
                />
              </svg>
              <span>{{ tx("Modello predefinito") }}</span>
            </div>
          </div>
        </template>
        <template #name-cell="{ row }">
          <div class="flex items-center ds-gap-compact min-w-0">
            <span
              class="flex items-center justify-center shrink-0 ds-size-control ds-radius-container ds-bg-elevated"
            >
              <TicketingProviderLogo
                v-if="row.original.ticketing"
                :provider="row.original.ticketing.provider"
              />
              <UIcon
                v-else
                name="i-lucide-bot"
                class="ds-size-icon-large"
                aria-hidden="true"
              />
            </span>
            <div class="min-w-0 ds-stack-micro">
              <div class="ds-font-semibold ds-text-primary break-words">
                {{ row.original.name }}
              </div>
              <div class="ds-type-metadata ds-text-muted break-words">
                {{ row.original.service }}
              </div>
            </div>
          </div>
        </template>
        <template #credential-cell="{ row }">
          <AppStatusBadge
            :icon="
              row.original.hasCredential ? 'i-lucide-link' : 'i-lucide-unplug'
            "
            :status="row.original.hasCredential ? 'success' : 'warning'"
          >
            {{
              row.original.hasCredential ? tx("Collegata") : tx("Da collegare")
            }}
          </AppStatusBadge>
        </template>
        <template #actions-cell="{ row }"
          ><AppIconAction
            :items="rowActions(row.original)"
            :disabled="busy || aiDialogs?.busy"
        /></template>
      </AppDataTable>
      <div
        v-else
        class="grid grid-cols-1 ds-gap-field sm:grid-cols-2 lg:grid-cols-3"
        :aria-label="tx('Elenco integrazioni')"
      >
        <p v-if="!filteredRows.length" class="ds-text-muted">
          {{ tx("Nessun dato") }}
        </p>
        <AppSection
          v-for="row in filteredRows"
          :key="row.id"
          variant="framed"
          class="ds-stack-field min-w-0"
        >
          <div class="flex items-center ds-gap-compact min-w-0">
            <span
              class="flex items-center justify-center shrink-0 ds-size-control ds-radius-container ds-bg-elevated"
            >
              <TicketingProviderLogo
                v-if="row.ticketing"
                :provider="row.ticketing.provider"
              />
              <UIcon
                v-else
                name="i-lucide-bot"
                class="ds-size-icon-large"
                aria-hidden="true"
              />
            </span>
            <div class="min-w-0 ds-stack-micro">
              <div class="ds-font-semibold ds-text-primary break-words">
                {{ row.name }}
              </div>
              <div class="ds-type-metadata ds-text-muted break-words">
                {{ row.service }}
              </div>
            </div>
            <AppIconAction
              :items="rowActions(row)"
              :disabled="busy || aiDialogs?.busy"
              class="ml-auto shrink-0"
            />
          </div>
          <div class="flex flex-wrap items-center ds-gap-related">
            <UBadge color="neutral" variant="subtle" class="w-fit">{{
              row.category
            }}</UBadge>
            <div v-if="row.ai" class="ds-text-primary break-words">
              {{ row.model }}
            </div>
            <AppInlineLink
              v-else-if="row.ticketing"
              tone="link"
              :href="row.url"
              :title="row.url"
              target="_blank"
              rel="noopener noreferrer"
              class="break-all"
              >{{ formatUrl(row.url) }}</AppInlineLink
            >
          </div>
          <template v-if="row.ticketing">
            <AppInlineLink
              v-if="row.connections > 0"
              class="ds-type-metadata text-left whitespace-normal"
              :aria-label="`${tx('Progetti')} · ${row.name}: ${row.connections}`"
              @click="selectedProjects = row.ticketing"
              >{{ row.connections }}
              {{
                tx(
                  row.connections === 1
                    ? "progetto associato"
                    : "progetti associati",
                )
              }}</AppInlineLink
            >
            <div v-else class="ds-type-metadata ds-text-muted">
              {{ row.connections }} {{ tx("progetti associati") }}
            </div>
          </template>
          <template v-else>
            <div
              v-if="row.isDefault"
              class="flex items-center ds-gap-micro ds-type-metadata ds-text-muted"
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 24 24"
                fill="currentColor"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                class="ds-size-icon-small shrink-0 ds-text-warning"
                aria-hidden="true"
              >
                <polygon
                  points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"
                />
              </svg>
              <span>{{ tx("Modello predefinito") }}</span>
            </div>
          </template>
          <div>
            <AppStatusBadge
              :icon="row.hasCredential ? 'i-lucide-link' : 'i-lucide-unplug'"
              :status="row.hasCredential ? 'success' : 'warning'"
            >
              {{ row.hasCredential ? tx("Collegata") : tx("Da collegare") }}
            </AppStatusBadge>
          </div>
        </AppSection>
      </div>
    </AppSection>
    <AppModal
      size="sm"
      :open="!!selectedProjects"
      :title="tx('Progetti')"
      :description="selectedProjects?.name"
      @update:open="!$event && (selectedProjects = null)"
    >
      <template #body
        ><AppProjectsModal
          v-if="selectedProjects"
          :ticketing-system-id="selectedProjects.id"
      /></template>
    </AppModal>
    <IntegrationsAiDialogs ref="aiDialogs" />
    <AppModal
      v-model:open="open"
      :busy="busy"
      :title="tx(ticketingLabels[state.provider].connect)"
      ><template #body
        ><UForm
          :schema="localizedSchema(ticketingSystemSchema)"
          :state="state"
          class="ds-stack-field"
          @submit="add"
          ><UFormField name="name" :label="tx('Nome')" required
            ><AppInput v-model="state.name" class="w-full" /></UFormField
          ><UFormField
            name="url"
            :label="tx(ticketingLabels[state.provider].url)"
            required
            ><AppInput
              v-model="state.url"
              type="url"
              class="w-full" /></UFormField
          ><TicketingJiraGuide v-if="state.provider === 'jira'" /><AppNotice
            color="error"
            :description="action.error.value"
          /><AppFormActions
            ><UButton icon="i-lucide-pencil" type="submit" :loading="busy">{{
              tx("Collega")
            }}</UButton></AppFormActions
          ></UForm
        ></template
      ></AppModal
    >
    <TicketingJiraLogin
      v-if="target?.provider === 'jira'"
      v-model:open="credentialOpen"
      :system-id="target.id"
    />
    <TicketingCredentialModal
      v-else-if="target"
      v-model:open="credentialOpen"
      :system-id="target.id"
      :provider="target.provider"
    />
    <AppConfirmModal
      :open="!!removing"
      :title="
        removing === 'credential'
          ? tx(
              target?.provider === 'jira'
                ? 'Scollega account Jira'
                : 'Rimuovi chiave personale',
            )
          : tx('Rimuovi sistema')
      "
      :body="
        removing === 'credential'
          ? tx(
              target?.provider === 'jira'
                ? 'Il tuo collegamento Jira sarà rimosso per tutti i progetti di questo sistema nell’organizzazione.'
                : 'La tua chiave sarà rimossa per tutti i progetti collegati a questo sistema nell’organizzazione.',
            )
          : tx(
              'Il sistema e le chiavi personali saranno rimossi da ForgIA. Le risorse esterne resteranno invariate.',
            )
      "
      :confirmation-text="
        removing === 'credential' ? tx('RIMUOVI') : tx('ELIMINA')
      "
      :confirm-label="tx('Rimuovi')"
      :cancel-label="tx('Annulla')"
      :busy="busy"
      :error="action.error.value"
      @update:open="!$event && (removing = null)"
      @confirm="remove"
    />
  </div>
</template>
