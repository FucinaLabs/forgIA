<script setup lang="ts">
import { useQueryClient } from "@tanstack/vue-query";
import type { RoleReference } from "#shared/types/users";
import type { RoleAssignmentsInput } from "#shared/types/assignments";
import { formatActionError, isAccessError } from "~/utils/errors";
import { readEnumParam, readStringParam } from "~/utils/url-filters";
const { tx } = useAppLocale();
const { identity, refreshIdentity } = useIdentity();
const request = useOrganizationFetch();
const queryClient = useQueryClient();
const impersonation = useImpersonation();
const overview = useAdminOverview();
const access = useGlobalAccess();
const roles = useRoles();
const route = useRoute();
const router = useRouter();
const tab = ref("users");
const hash = useHydratedHash();
watch(
  hash,
  (value) => {
    tab.value = value === "#roles" ? "roles" : "users";
  },
  { immediate: true },
);
const hydrationReady = useHydrationReady();
const initialQuery = readStringParam(route.query, "q");
const search = ref(initialQuery);
const appliedSearch = ref(initialQuery);
const view = ref<"table" | "cards">(
  readEnumParam(route.query, "view", ["table", "cards"], "table"),
);
const roleFilter = ref(readStringParam(route.query, "role") || "all");
const roleReferences = computed<RoleReference[]>(
  () => roles.data.value?.systemRoles ?? [],
);
const selectedFilterRole = computed(() =>
  roleReferences.value.find(
    (role) => `${role.scope}:${role.id}` === roleFilter.value,
  ),
);
const filteredRolePeople = useRolePeople(selectedFilterRole);
const rolePersonIds = computed(
  () =>
    new Set(
      filteredRolePeople.data.value?.items.map((person) => person.id) ?? [],
    ),
);
const inspectingRole = ref<RoleReference>();
const inviting = ref(false);
const inviteBusy = ref(false);
const personId = ref<string | null>(null);
const recoveringId = ref<string | null>(null);
const recoveringPerson = computed(() =>
  people.value.find((person) => person.id === recoveringId.value),
);
const removingId = ref<string | null>(null);
const removingPerson = computed(() =>
  people.value.find((person) => person.id === removingId.value),
);
const removalScope = ref<"company" | "installation">("company");
const removalOptions = computed(() => [
  {
    value: "company",
    label: tx("Solo da questa organizzazione"),
    description: tx(
      "Rimuove accesso, ruoli e chiavi personali dell’organizzazione. L’account resta disponibile nelle altre organizzazioni.",
    ),
  },
  ...(identity.value?.user?.isInstallationAdmin
    ? [
        {
          value: "installation",
          label: tx("Da tutta l’installazione"),
          description: tx(
            "Elimina definitivamente l’account e gli accessi a tutte le organizzazioni.",
          ),
        },
      ]
    : []),
]);
const confirmRemoval = ref(false);
const removalError = ref("");
const selectedPerson = computed(() =>
  access.data.value?.people.find((person) => person.id === personId.value),
);
const busy = ref(false);
const saveError = ref("");
function refreshPeople() {
  void Promise.all([overview.refetch(), access.refetch()]);
}
const notice = useAppNotification();
const { syncToUrl } = useUrlQuerySync(() => ({
  q: appliedSearch.value.trim() || undefined,
  role:
    tab.value === "users" && roleFilter.value !== "all"
      ? roleFilter.value
      : undefined,
  view: view.value === "table" ? undefined : view.value,
}));
watch(tab, (nextTab, prevTab) => {
  if (!prevTab || nextTab === prevTab) return;
  search.value = "";
  appliedSearch.value = "";
  roleFilter.value = "all";
  if (import.meta.client) {
    const targetHash = nextTab === "roles" ? "#roles" : "";
    if (route.hash !== targetHash) {
      void router.replace({
        query: mergeUrlQuery(route.query, {
          q: undefined,
          role: undefined,
          view: view.value === "table" ? undefined : view.value,
        }).next,
        hash: targetHash,
      });
    }
  }
});
watch([appliedSearch, roleFilter, view], () => {
  syncToUrl();
});
watch(
  () => identity.value?.user?.isAdmin,
  (allowed) => {
    if (allowed) return;
    inviting.value = false;
    personId.value = null;
    inspectingRole.value = undefined;
    void router.replace("/");
  },
);
const people = computed(() =>
  (access.data.value?.people ?? [])
    .filter(
      (person) =>
        roleFilter.value === "all" || rolePersonIds.value.has(person.id),
    )
    .map((person) => ({
      ...person,
      twoFactorEnabled: false,
      ...overview.data.value?.people.find((item) => item.id === person.id),
    })),
);
function scopeLabel(scope: RoleReference["scope"]) {
  return tx(
    scope === "installation"
      ? "ForgIA"
      : scope === "company"
        ? "Organizzazione"
        : scope === "client"
          ? "Cliente"
          : "Progetto",
  );
}
const roleRows = computed(() => {
  const query = appliedSearch.value.trim().toLowerCase();
  return (roles.data.value?.systemRoles ?? [])
    .map((role) => ({
      ...role,
      label: tx(role.name),
      scopeLabel: scopeLabel(role.scope),
      description: tx(role.description),
    }))
    .filter(
      (role) =>
        !query ||
        role.label.toLowerCase().includes(query) ||
        role.scopeLabel.toLowerCase().includes(query) ||
        role.description.toLowerCase().includes(query),
    );
});
function inspect(id: string) {
  saveError.value = "";
  personId.value = id;
}
async function removePerson() {
  if (!removingPerson.value || busy.value) return;
  busy.value = true;
  removalError.value = "";
  try {
    await request(
      `/api/admin/people/${encodeURIComponent(removingPerson.value.id)}`,
      { method: "DELETE", body: { scope: removalScope.value }, retry: 0 },
    );
    confirmRemoval.value = false;
    removingId.value = null;
    await queryClient.invalidateQueries();
    notice.show({ title: tx("Utente rimosso."), color: "success" });
  } catch (error) {
    removalError.value = formatActionError(error);
  } finally {
    busy.value = false;
  }
}
async function savePerson(input: RoleAssignmentsInput) {
  if (!personId.value || busy.value) return;
  busy.value = true;
  saveError.value = "";
  try {
    await request(
      `/api/admin/people/${encodeURIComponent(personId.value)}/roles`,
      { method: "PUT", body: input, retry: 0 },
    );
    personId.value = null;
    await Promise.all([queryClient.invalidateQueries(), refreshIdentity()]);
    notice.show({ title: tx("Ruoli aggiornati."), color: "success" });
  } catch (error) {
    saveError.value = formatActionError(error);
    if (isAccessError(error)) await refreshIdentity().catch(() => undefined);
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <div v-if="identity?.user?.isAdmin" class="min-w-0 ds-stack-section">
    <ClientOnly
      ><Teleport to="#section-actions"
        ><AppFormActions
          ><UButton
            v-if="tab === 'users' && overview.data.value"
            icon="i-lucide-user-plus"
            @click="inviting = true"
            >{{ tx("Invita") }}</UButton
          ></AppFormActions
        ></Teleport
      ></ClientOnly
    >
    <AppSection variant="framed" class="ds-stack-section">
      <AppNotice
        v-if="
          overview.error.value ||
          access.error.value ||
          roles.error.value ||
          filteredRolePeople.error.value
        "
        :trigger="
          overview.error.value ||
          access.error.value ||
          roles.error.value ||
          filteredRolePeople.error.value
        "
        :title="tx('Impossibile aggiornare gli utenti e i ruoli.')"
        color="error"
        :actions="[
          {
            label: tx('Riprova caricamento'),
            onClick: () => {
              void overview.refetch();
              void access.refetch();
              void roles.refetch();
              void filteredRolePeople.refetch();
            },
          },
        ]"
      />
      <AppToolbar>
        <div class="flex w-full min-w-0 flex-wrap items-center ds-gap-related">
          <UTabs
            v-model="tab"
            :content="false"
            :items="[
              {
                label: tx('Utenti'),
                value: 'users',
                badge: !access.error.value
                  ? access.data.value?.people.length
                  : undefined,
              },
              {
                label: tx('Ruoli'),
                value: 'roles',
                badge: !roles.error.value
                  ? roles.data.value?.systemRoles.length
                  : undefined,
              },
            ]"
            :aria-label="tx('Utenti e ruoli')"
          />
          <AppSelectMenu
            v-if="tab === 'users'"
            v-model="roleFilter"
            :filter-label="tx('Ruolo')"
            :aria-label="tx('Filtra per ruolo')"
            :loading="filteredRolePeople.isFetching.value"
            :items="[
              { label: tx('Tutti i ruoli'), value: 'all' },
              ...roleReferences.map((role) => ({
                label: `${tx(role.name)} · ${scopeLabel(role.scope)}`,
                value: `${role.scope}:${role.id}`,
              })),
            ]"
            value-key="value"
            class="w-full sm:ds-w-picker"
          />
          <div
            class="flex w-full min-w-0 items-center ds-gap-related sm:ml-auto sm:w-auto"
          >
            <AppSearch
              v-model="search"
              :disabled="!hydrationReady"
              align="start"
              :aria-label="
                tab === 'users' ? tx('Cerca utenti') : tx('Cerca ruoli')
              "
              @search="appliedSearch = $event"
            />
          </div>
          <UButton
            type="button"
            color="neutral"
            variant="outline"
            :icon="view === 'table' ? 'i-lucide-layout-grid' : 'i-lucide-list'"
            :aria-label="
              view === 'table' ? tx('Mostra a schede') : tx('Mostra tabella')
            "
            class="ml-auto sm:ds-ml-none"
            @click="view = view === 'table' ? 'cards' : 'table'"
          />
        </div>
      </AppToolbar>
      <AdminPeopleTable
        v-if="
          tab === 'users' &&
          access.data.value &&
          overview.data.value &&
          identity?.user
        "
        :people="people"
        :access="access.data.value"
        :search-query="appliedSearch"
        :viewer-id="identity.user.id"
        :loading="filteredRolePeople.isFetching.value"
        :view="view"
        @permissions="inspect"
        @impersonate="impersonation.start($event)"
        @recover="recoveringId = $event"
        @remove="
          removingId = $event;
          removalScope = 'company';
          removalError = '';
        "
      />
      <div
        v-else-if="tab === 'roles' && roles.data.value && view === 'cards'"
        class="grid grid-cols-1 ds-gap-field sm:grid-cols-2 lg:grid-cols-3"
        :aria-label="tx('Ruoli')"
      >
        <AppSection
          v-for="role in roleRows"
          :key="`${role.scope}:${role.id}`"
          variant="framed"
          class="ds-stack-field min-w-0"
        >
          <div class="flex items-start justify-between ds-gap-related">
            <h3 class="ds-font-semibold ds-text-primary">{{ role.label }}</h3>
            <UBadge color="neutral" variant="subtle">{{
              role.scopeLabel
            }}</UBadge>
          </div>
          <p class="ds-type-body ds-text-muted">{{ role.description }}</p>
          <UButton
            variant="link"
            color="neutral"
            class="ds-inline-link w-fit"
            :aria-label="
              tx('Mostra utenti con ruolo {value0}', { value0: role.label })
            "
            @click="inspectingRole = role"
            >{{ tx("Utenti") }}: {{ role.assigned }}</UButton
          >
        </AppSection>
      </div>
      <AppDataTable
        v-else-if="tab === 'roles' && roles.data.value"
        :data="roleRows"
        :search="false"
        :search-query="appliedSearch"
        :caption="tx('Ruoli')"
        :columns="[
          { accessorKey: 'label', header: tx('Ruolo') },
          { accessorKey: 'scopeLabel', header: tx('Ambito') },
          { accessorKey: 'description', header: tx('Descrizione') },
          { accessorKey: 'assigned', header: tx('Utenti') },
        ]"
      >
        <template #assigned-cell="{ row }"
          ><UButton
            variant="link"
            color="neutral"
            :aria-label="
              tx('Mostra utenti con ruolo {value0}', {
                value0: row.original.label,
              })
            "
            @click="inspectingRole = row.original"
            >{{ row.original.assigned }}</UButton
          ></template
        >
      </AppDataTable>
      <p v-else role="status">{{ tx("Caricamento…") }}</p>
    </AppSection>
    <AppModal
      :open="!!removingPerson && !confirmRemoval"
      :title="tx('Rimuovi utente')"
      :description="removingPerson?.email"
      @update:open="
        (value) => {
          if (!value) removingId = null;
        }
      "
    >
      <template #body>
        <fieldset class="ds-stack-field">
          <legend class="ds-mb-field ds-type-body ds-font-medium">
            {{ tx("Scegli l’ambito della rimozione.") }}
          </legend>
          <label
            v-for="option in removalOptions"
            :key="option.value"
            class="flex cursor-pointer items-start ds-gap-field ds-radius-container ds-outline ds-p-field transition-colors"
            :class="
              removalScope === option.value
                ? 'ds-border-active ds-bg-accent-subtle'
                : 'ds-border hover:ds-bg-elevated'
            "
          >
            <span class="flex ds-h-icon-xl shrink-0 items-center"
              ><input
                v-model="removalScope"
                type="radio"
                name="removal-scope"
                :value="option.value"
                class="accent-primary"
            /></span>
            <span class="ds-stack-related"
              ><span class="block ds-font-medium">{{ option.label }}</span
              ><span class="block ds-type-body ds-text-muted">{{
                option.description
              }}</span></span
            >
          </label>
        </fieldset>
      </template>
      <template #footer>
        <div class="flex w-full flex-wrap justify-end ds-gap-field">
          <UButton
            color="neutral"
            variant="outline"
            @click="removingId = null"
            >{{ tx("Annulla") }}</UButton
          >
          <UButton @click="confirmRemoval = true">{{ tx("Continua") }}</UButton>
        </div>
      </template>
    </AppModal>
    <AppConfirmModal
      :open="confirmRemoval"
      :title="tx('Conferma rimozione utente')"
      :description="
        removalScope === 'company'
          ? tx('La persona perderà l’accesso a questa organizzazione.')
          : tx(
              'L’account e gli accessi a tutte le organizzazioni saranno eliminati definitivamente.',
            )
      "
      :confirmation-text="removingPerson?.email"
      :confirm-label="tx('Rimuovi utente')"
      :cancel-label="tx('Annulla')"
      :error="removalError"
      :busy="busy"
      @update:open="confirmRemoval = $event"
      @confirm="removePerson"
    />
    <UsersRecoveryModal
      :person="recoveringPerson"
      :smtp-configured="!!overview.data.value?.settings.smtpConfigured"
      @close="recoveringId = null"
      @updated="refreshPeople"
    />
    <AppModal v-model:open="inviting" :title="tx('Invita')" :busy="inviteBusy"
      ><template #body
        ><AdminInviteForm
          @busy="inviteBusy = $event"
          v-if="inviting && overview.data.value"
          :settings="overview.data.value.settings" /></template
    ></AppModal>
    <AppModal
      :open="!!selectedPerson"
      size="md"
      :title="tx('Ruoli di {value0}', { value0: selectedPerson?.name || '' })"
      :description="selectedPerson?.email"
      :busy="busy"
      @update:open="
        (value) => {
          if (!value) personId = null;
        }
      "
    >
      <template #body
        ><UsersAccessSummary
          v-if="selectedPerson"
          :key="selectedPerson.id"
          :id="selectedPerson.id"
          :busy="busy"
          :error="saveError"
          @save="savePerson"
          @cancel="personId = null"
      /></template>
    </AppModal>
    <AppModal
      :open="!!inspectingRole"
      size="xl"
      :title="
        tx('Utenti · {value0}', {
          value0: inspectingRole ? tx(inspectingRole.name) : '',
        })
      "
      @update:open="
        (value) => {
          if (!value) inspectingRole = undefined;
        }
      "
      ><template #body
        ><UsersRolePeople
          v-if="inspectingRole"
          :key="inspectingRole.id"
          :role="inspectingRole" /></template
    ></AppModal>
  </div>
</template>
