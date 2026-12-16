<script setup lang="ts">
import type {
  RepositoryInput,
  RepositoryRecord,
  RepositoryProbe,
} from "#shared/schemas/repositories";
import {
  repositoryInputSchema,
  repositorySyncSchema,
} from "#shared/schemas/repositories";
import type { ProjectRecord } from "#shared/types/projects";
import { formatActionError } from "~/utils/errors";
const props = defineProps<{ project: ProjectRecord }>();
const { tx, localizedSchema, formatDate } = useAppLocale();
const { data, error, refetch } = useProjectResource(
  computed(() => props.project.id),
  "repositories",
);
const request = useOrganizationFetch();
const scope = useOrganizationScope();
const { $queryClient } = useNuxtApp();
const action = useAction();
const open = ref(false);
const syncTarget = ref<RepositoryRecord | null>(null);
const syncToken = ref("");
const syncingId = ref<string | null>(null);
const syncMessage = ref("");
const visibilityFilter = ref<"all" | "public" | "private">("all");
const credentialFilter = ref<"all" | "saved" | "missing">("all");
const filteredRepositories = computed(() =>
  (data.value?.items || []).filter((repository) => {
    const matchesVisibility =
      visibilityFilter.value === "all" ||
      repository.visibility === visibilityFilter.value;
    const matchesCredential =
      credentialFilter.value === "all" ||
      (credentialFilter.value === "saved"
        ? repository.hasCredential
        : repository.visibility !== "public" && !repository.hasCredential);
    return matchesVisibility && matchesCredential;
  }),
);
watch(syncTarget, () => {
  syncToken.value = "";
});
async function synchronize(row: RepositoryRecord) {
  syncingId.value = row.id;
  syncMessage.value = "";
  await action.run(async () => {
    try {
      const result = await request<{ updated: boolean }>(
        `${base.value}/${row.id}/sync`,
        {
          method: "POST",
          body: { revision: row.revision, token: syncToken.value },
          retry: 0,
        },
      );
      syncTarget.value = null;
      syncMessage.value = result.updated
        ? tx("Copia locale aggiornata.")
        : tx("La copia locale è già aggiornata.");
      await invalidate();
    } finally {
      syncToken.value = "";
    }
  });
  syncingId.value = null;
}
function startSync(row: RepositoryRecord) {
  action.error.value = "";
  syncMessage.value = "";
  if (row.visibility === "private" && !row.hasCredential)
    syncTarget.value = row;
  else void synchronize(row);
}
const selected = ref<RepositoryRecord | null>(null);
const exclusionsTarget = ref<RepositoryRecord | null>(null);
const exclusionsBusy = ref(false);
const outcome = ref<RepositoryProbe | null>(null);

const confirmation = ref<{
  row: RepositoryRecord;
  kind: "disconnect" | "credential";
} | null>(null);
const state = reactive<RepositoryInput>({
  name: "",
  url: "",
  visibility: "public",
  username: "oauth2",
  token: "",
  credentialMode: "temporary",
  referenceBranch: "",
});
const manages = computed(
  () =>
    props.project.state === "active" &&
    props.project.capabilities.includes("project.repositories.manage"),
);
const base = computed(() => `/api/projects/${props.project.id}/repositories`);
defineExpose({ openCreate: () => edit() });
function edit(row?: RepositoryRecord) {
  action.error.value = "";
  selected.value = row || null;
  outcome.value = null;
  Object.assign(state, {
    name: row?.name || "",
    url: row?.url || "",
    visibility: row?.visibility || "public",
    username: row?.username || "oauth2",
    token: "",
    credentialMode: row?.hasCredential ? "saved" : "temporary",
    referenceBranch: row?.referenceBranch || "",
    revision: row?.revision,
  });
  open.value = true;
}
watch(open, (value) => {
  if (!value) {
    state.token = "";
    state.url = "";
    outcome.value = null;
  }
});
onBeforeUnmount(() => {
  syncToken.value = "";
  state.token = "";
  state.url = "";
});
const endpoint = computed(() =>
  selected.value ? `${base.value}/${selected.value.id}` : base.value,
);
async function invalidate() {
  await $queryClient.invalidateQueries({ queryKey: ["projects", scope] });
}
async function probe() {
  await action.run(async () => {
    try {
      const result = await request<RepositoryProbe>(`${endpoint.value}/probe`, {
        method: "POST",
        body: repositoryInputSchema.parse(state),
        retry: 0,
      });
      outcome.value = result;
      if (!state.referenceBranch && !selected.value)
        state.referenceBranch = result.defaultBranch || "";
    } finally {
      if (state.credentialMode === "temporary") state.token = "";
    }
  });
}
async function save() {
  await action.run(async () => {
    try {
      await request(endpoint.value, {
        method: selected.value ? "PUT" : "POST",
        body: repositoryInputSchema.parse(state),
        retry: 0,
      });
      state.token = "";
      open.value = false;
      await invalidate();
    } finally {
      if (state.credentialMode === "temporary") state.token = "";
    }
  });
}
async function confirm() {
  if (!confirmation.value) return;
  const { row, kind } = confirmation.value;
  await action.run(async () => {
    await request(
      `${base.value}/${row.id}${kind === "credential" ? "/credential" : ""}`,
      { method: "DELETE", body: { revision: row.revision }, retry: 0 },
    );
    confirmation.value = null;
    await invalidate();
  });
}
function items(row: RepositoryRecord) {
  return [
    {
      label: tx("Esclusioni AI"),
      icon: "i-lucide-shield-check",
      onSelect: () => {
        exclusionsTarget.value = row;
      },
    },
    {
      label: tx("Modifica"),
      icon: "i-lucide-pencil",
      onSelect: () => edit(row),
    },
    ...(row.hasCredential
      ? [
          {
            label: tx("Rimuovi credenziale salvata"),
            icon: "i-lucide-key-round",
            onSelect: () => {
              action.error.value = "";
              confirmation.value = { row, kind: "credential" };
            },
          },
        ]
      : []),
    {
      label: tx("Scollega repository"),
      icon: "i-lucide-unplug",
      color: "error" as const,
      onSelect: () => {
        action.error.value = "";
        confirmation.value = { row, kind: "disconnect" };
      },
    },
  ];
}
</script>
<template>
  <div class="min-w-0 ds-stack-field">
    <AppSection variant="framed" class="ds-stack-section">
      <AppNotice
        v-if="error"
        :trigger="error"
        color="error"
        :title="formatActionError(error)"
        :actions="[
          { label: tx('Riprova caricamento'), onClick: () => refetch() },
        ]"
      />
      <AppNotice
        color="error"
        v-if="!open && !confirmation && !syncTarget"
        :description="action.error.value"
      />
      <AppNotice v-if="syncMessage" color="success" :title="syncMessage" />
      <AppDataTable
        :data="filteredRepositories"
        :aria-label="tx('Repository del progetto')"
        :columns="[
          { accessorKey: 'name', header: tx('Repository') },
          { accessorKey: 'referenceBranch', header: tx('Branch') },
          { id: 'access', header: tx('Accesso') },
          { id: 'sync', header: tx('Ultima sincronizzazione') },
          { id: 'actions', header: tx('Azioni') },
        ]"
      >
        <template #filters>
          <AppSelectMenu
            v-model="visibilityFilter"
            :filter-label="tx('Visibilità')"
            :items="[
              { label: tx('Tutti'), value: 'all' },
              { label: tx('Pubblico'), value: 'public' },
              { label: tx('Privato'), value: 'private' },
            ]"
            :aria-label="tx('Filtra per visibilità')"
            class="w-full sm:w-fit sm:ds-max-w-filter"
          />
          <AppSelectMenu
            v-model="credentialFilter"
            :filter-label="tx('Credenziale')"
            :items="[
              { label: tx('Tutti'), value: 'all' },
              { label: tx('Salvata'), value: 'saved' },
              { label: tx('Senza credenziale'), value: 'missing' },
            ]"
            :aria-label="tx('Filtra per credenziale')"
            class="w-full sm:w-fit sm:ds-max-w-filter"
          />
        </template>
        <template #name-cell="{ row }">
          <div class="flex items-center ds-gap-compact">
            <span
              aria-hidden="true"
              class="ds-provider-mask ds-provider-github inline-block ds-size-icon-large shrink-0 ds-bg-current"
            />
            <div class="min-w-0 ds-stack-micro">
              <div class="ds-font-semibold break-words">
                {{ row.original.name }}
              </div>
              <AppInlineLink
                :href="row.original.url"
                tone="link"
                :title="row.original.url"
                target="_blank"
                rel="noopener noreferrer"
                class="ds-type-metadata break-all"
              >
                {{ row.original.url }}
              </AppInlineLink>
            </div>
          </div>
        </template>
        <template #referenceBranch-cell="{ row }">
          <div class="flex items-center ds-gap-compact">
            <UIcon
              name="i-lucide-git-branch"
              class="ds-size-icon ds-text-muted shrink-0"
              aria-hidden="true"
            />
            <UBadge
              v-if="row.original.referenceBranch"
              color="neutral"
              variant="soft"
            >
              {{ row.original.referenceBranch }}
            </UBadge>
            <span v-else class="ds-type-metadata ds-text-muted">
              {{ tx("Repository vuoto") }}
            </span>
          </div>
        </template>
        <template #access-cell="{ row }">
          <div class="ds-stack-micro">
            <div class="flex items-center ds-gap-compact">
              <UIcon
                v-if="row.original.visibility === 'public'"
                name="i-lucide-globe-2"
                class="ds-size-icon-small ds-text-muted shrink-0"
                aria-hidden="true"
              />
              {{
                row.original.visibility === "public"
                  ? tx("Pubblico")
                  : tx("Privato")
              }}
            </div>
            <AppStatusBadge
              v-if="
                row.original.visibility !== 'public' &&
                row.original.hasCredential
              "
              status="success"
              icon="i-lucide-key-round"
            >
              {{ tx("Salvata") }}
            </AppStatusBadge>
            <div
              v-else
              class="flex items-center ds-gap-compact ds-type-metadata ds-text-muted"
            >
              <UIcon
                name="i-lucide-unplug"
                class="ds-size-icon-small shrink-0"
                aria-hidden="true"
              />
              {{
                row.original.visibility === "public"
                  ? tx("Non richiesta")
                  : tx("Token a ogni operazione")
              }}
            </div>
          </div>
        </template>
        <template #sync-cell="{ row }">
          <div class="ds-stack-micro">
            <div>
              {{
                row.original.syncedAt
                  ? formatDate(row.original.syncedAt)
                  : tx("Mai sincronizzato")
              }}
            </div>
            <UBadge
              v-if="row.original.headOid"
              color="neutral"
              variant="soft"
              class="ds-font-mono"
              :title="row.original.headOid"
            >
              {{ row.original.headOid.slice(0, 8) }}
            </UBadge>
            <span v-else class="ds-type-metadata ds-font-mono ds-text-muted">
              {{ row.original.headOid?.slice(0, 8) || "—" }}
            </span>
          </div>
        </template>
        <template #actions-cell="{ row }">
          <AppIconAction
            v-if="manages"
            :disabled="action.busy.value"
            :items="[
              {
                label: tx('Sincronizza repository {value0}', {
                  value0: row.original.name,
                }),
                icon: 'i-lucide-refresh-cw',
                disabled: !row.original.referenceBranch,
                onSelect: () => startSync(row.original),
              },
              ...items(row.original),
            ]"
          />
        </template>
      </AppDataTable>
    </AppSection>
    <AppModal
      :open="!!exclusionsTarget"
      :title="tx('Esclusioni AI')"
      :description="exclusionsTarget?.name"
      :busy="exclusionsBusy"
      size="lg"
      @update:open="
        (value) => {
          if (!value) exclusionsTarget = null;
        }
      "
    >
      <template #body>
        <div class="ds-exclusions-modal-layout">
          <RepositoriesExclusionsForm
            v-if="exclusionsTarget"
            :endpoint="`${base}/${exclusionsTarget.id}/ai-exclusions`"
            :editable="manages"
            @busy="exclusionsBusy = $event"
          />
        </div>
      </template>
    </AppModal>
    <AppModal
      :open="!!syncTarget"
      :title="tx('Sincronizza da Git')"
      :busy="action.busy.value"
      @update:open="
        (value) => {
          if (!value) syncTarget = null;
        }
      "
    >
      <template #body>
        <UForm
          :state="{ revision: syncTarget?.revision, token: syncToken }"
          :schema="localizedSchema(repositorySyncSchema)"
          class="ds-stack-field"
          @submit="syncTarget && synchronize(syncTarget)"
        >
          <UFormField :label="tx('Token Git')" name="token" required
            ><AppInput
              v-model="syncToken"
              type="password"
              autocomplete="off"
              class="w-full"
              :disabled="action.busy.value"
          /></UFormField>
          <AppNotice color="error" :description="action.error.value" />
          <AppFormActions>
            <UButton
              type="submit"
              :loading="action.busy.value"
              :disabled="!syncToken"
              >{{ tx("Sincronizza da Git") }}</UButton><UButton
              color="neutral"
              variant="outline"
              :disabled="action.busy.value"
              @click="syncTarget = null"
              >{{ tx("Annulla") }}</UButton
            >
          </AppFormActions>
        </UForm>
      </template>
    </AppModal>
    <AppModal
      v-model:open="open"
      :title="selected ? tx('Modifica repository') : tx('Collega repository')"
      :description="
        tx(
          'Il collegamento e i cambi di URL o branch si completano solo dopo aver acquisito la copia del codice.',
        )
      "
      :busy="action.busy.value"
      ><template #body>
        <UForm
          v-if="open"
          :state="state"
          :schema="localizedSchema(repositoryInputSchema)"
          class="ds-stack-group"
          @submit="save"
        >
          <UFormField :label="tx('Nome')" name="name" required
            ><AppInput
              v-model="state.name"
              :disabled="action.busy.value"
              class="w-full"
          /></UFormField>
          <UFormField
            :label="tx('URL Git HTTPS')"
            name="url"
            required
            :description="
              tx(
                'Puoi incollare un URL con token solo scegliendo di salvare la credenziale.',
              )
            "
            ><AppInput
              v-model="state.url"
              type="password"
              autocomplete="off"
              :disabled="action.busy.value"
              class="w-full"
          /></UFormField>
          <UFormField :label="tx('Visibilità')" name="visibility" required
            ><AppSelectMenu
              v-model="state.visibility"
              :aria-label="tx('Visibilità')"
              :items="[
                { label: tx('Pubblico'), value: 'public' },
                { label: tx('Privato'), value: 'private' },
              ]"
              :disabled="action.busy.value"
              class="w-full"
          /></UFormField>
          <template v-if="state.visibility === 'private'">
            <UFormField :label="tx('Credenziale')" name="credentialMode"
              ><AppSelectMenu
                v-model="state.credentialMode"
                :aria-label="tx('Credenziale')"
                :items="[
                  { label: tx('Token a ogni operazione'), value: 'temporary' },
                  { label: tx('Salva credenziale cifrata'), value: 'saved' },
                ]"
                :disabled="action.busy.value"
                class="w-full"
            /></UFormField>
            <UFormField :label="tx('Nome utente Git')" name="username"
              ><AppInput
                v-model="state.username"
                autocomplete="off"
                :disabled="action.busy.value"
                class="w-full"
            /></UFormField>
            <UFormField
              :label="tx('Token Git')"
              name="token"
              :description="
                selected?.hasCredential && state.credentialMode === 'saved'
                  ? tx(
                      'Lascia vuoto per conservare il token salvato sullo stesso URL.',
                    )
                  : tx(
                      'Il token temporaneo vale solo per questa operazione e non viene salvato.',
                    )
              "
              ><AppInput
                v-model="state.token"
                type="password"
                autocomplete="new-password"
                :disabled="action.busy.value"
                class="w-full"
            /></UFormField>
          </template>
          <UButton
            type="button"
            color="neutral"
            variant="outline"
            :loading="action.busy.value"
            @click="probe"
            >{{ tx("Verifica accesso") }}</UButton
          >
          <AppNotice
            v-if="outcome"
            color="success"
            :title="
              outcome.empty
                ? tx('Accesso verificato. Il repository è vuoto.')
                : tx('Accesso verificato.')
            "
          />
          <UFormField
            :label="tx('Branch di riferimento')"
            name="referenceBranch"
            :description="
              tx(
                'Se non indicato, viene proposto il branch predefinito del repository.',
              )
            "
          >
            <AppSelectMenu
              v-if="outcome?.branches.length"
              :aria-label="tx('Branch di riferimento')"
              v-model="state.referenceBranch"
              :items="outcome.branches"
              :disabled="action.busy.value"
              class="w-full"
            /><AppInput
              v-else
              v-model="state.referenceBranch"
              :disabled="action.busy.value"
              class="w-full"
            />
          </UFormField>
          <AppNotice color="error" :description="action.error.value" />
          <AppFormActions>
            <UButton type="submit" :loading="action.busy.value">{{
              selected ? tx("Salva modifiche") : tx("Collega repository")
            }}</UButton><UButton
              type="button"
              color="neutral"
              variant="outline"
              :disabled="action.busy.value"
              @click="open = false"
              >{{ tx("Annulla") }}</UButton
            >
          </AppFormActions>
        </UForm>
      </template></AppModal
    >
    <AppConfirmModal
      :open="!!confirmation"
      :title="
        confirmation?.kind === 'credential'
          ? tx('Rimuovi credenziale salvata')
          : tx('Scollega repository')
      "
      :body="
        confirmation?.kind === 'credential'
          ? tx(
              'Il repository resterà collegato. I prossimi accessi privati richiederanno un token temporaneo.',
            )
          : tx(
              'Il collegamento sarà rimosso da ForgIA. Il repository esterno resterà intatto.',
            )
      "
      :confirmation-text="
        confirmation?.kind === 'credential' ? tx('RIMUOVI') : tx('SCOLLEGA')
      "
      :confirm-label="tx('Conferma')"
      :cancel-label="tx('Annulla')"
      :busy="action.busy.value"
      :error="action.error.value"
      @update:open="!$event && (confirmation = null)"
      @confirm="confirm"
    />
  </div>
</template>
