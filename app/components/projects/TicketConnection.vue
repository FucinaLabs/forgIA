<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import type { DropdownMenuItem } from "@nuxt/ui";
import type {
  TicketingConnection,
  TicketPage,
  TicketStatus,
  Ticket,
} from "#shared/schemas/ticketing";
import { formatActionError } from "~/utils/errors";
import { ticketingLabels } from "#shared/ticketing/providers";
import {
  readIntParam,
  readPageSizeParam,
  readStringParam,
} from "~/utils/url-filters";
const props = defineProps<{
  projectId: string;
  connection: TicketingConnection;
  active: boolean;
  manages: boolean;
  busy: boolean;
  canInterview: boolean;
  selected: boolean;
  first: boolean;
}>();
const emit = defineEmits<{
  disconnect: [];
  summary: [
    summary: {
      name: string | null;
      loading: boolean;
      tickets: number | null;
      interviews: number | null;
    },
  ];
}>();
const interviewCount = ref<number | null>(null);
const interviews = ref<{ open: (ticket?: Ticket) => void } | null>(null);
const { tx, formatDate } = useAppLocale();
const { designUi } = useDesignSystem();
const request = useOrganizationFetch();
const scope = useOrganizationScope();
const ALL_STATUSES = "__all__";
const route = useRoute();
const initialTicketQuery = props.selected
  ? readStringParam(route.query, "q")
  : "";
const statusId = ref(
  props.selected
    ? readStringParam(route.query, "status", 80) || ALL_STATUSES
    : ALL_STATUSES,
);
const { value: filteredStatusId } = useDebouncedValue(statusId);
const searchInput = ref(initialTicketQuery);
const search = ref(initialTicketQuery);
const page = ref(props.selected ? readIntParam(route.query, "page", 1) : 1);
const pageSize = ref<number>(
  props.selected ? readPageSizeParam(route.query, "pageSize", 20) : 20,
);
const { syncToUrl } = useUrlQuerySync(
  () => ({
    // A separate router.replace for the tab would race the restored filters.
    ticketing:
      props.first && !route.query.interview ? undefined : props.connection.id,
    status: statusId.value === ALL_STATUSES ? undefined : statusId.value,
    q: search.value.trim() || undefined,
    page: page.value === 1 ? undefined : page.value,
    pageSize: pageSize.value === 20 ? undefined : pageSize.value,
  }),
  { enabled: () => props.active && props.selected },
);
watch([statusId, search, page, pageSize, () => props.selected], syncToUrl, {
  immediate: true,
});
const enabled = computed(() => props.active && props.connection.hasCredential);
const statuses = useQuery(
  computed(() => {
    const projectId = props.projectId,
      connectionId = props.connection.id;
    return {
      queryKey: ["ticketing", scope, projectId, "statuses", connectionId],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        request<{ items: TicketStatus[] }>(
          `/api/projects/${projectId}/ticketing/${connectionId}`,
          { method: "POST", body: { action: "statuses" }, retry: 0, signal },
        ),
      enabled: enabled.value,
    };
  }),
);
const statusOptions = computed(() => [
  { label: tx("Tutti gli stati"), value: ALL_STATUSES },
  ...(!statuses.error.value ? (statuses.data.value?.items ?? []) : [])
    .filter((item) => item.id !== "")
    .map((item) => ({ label: item.name, value: item.id })),
]);
watch(
  () => statuses.data.value?.items,
  (items) => {
    if (
      props.connection.provider === "redmine" &&
      items &&
      statusId.value !== ALL_STATUSES &&
      !items.some((item) => item.id === statusId.value)
    )
      statusId.value = ALL_STATUSES;
  },
);
function ticketOptions(
  q: string,
  status: string,
  currentPage: number,
  size: number,
) {
  const projectId = props.projectId,
    connectionId = props.connection.id;
  const input = {
    action: "search",
    q,
    statusId: status,
    page: currentPage,
    pageSize: size,
  };
  return {
    queryKey: [
      "ticketing",
      scope,
      projectId,
      "tickets",
      connectionId,
      input.q,
      input.statusId,
      input.page,
      input.pageSize,
    ],
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      request<TicketPage>(
        `/api/projects/${projectId}/ticketing/${connectionId}`,
        { method: "POST", body: input, retry: 0, signal },
      ),
    enabled: enabled.value,
    placeholderData: (
      previous: TicketPage | undefined,
      previousQuery: unknown,
    ) => {
      const key = (previousQuery as { queryKey?: unknown[] } | undefined)
        ?.queryKey;
      return key?.[1] === scope &&
        key?.[2] === projectId &&
        key?.[4] === connectionId &&
        key?.[5] === input.q &&
        key?.[6] === input.statusId &&
        key?.[8] === input.pageSize
        ? previous
        : undefined;
    },
  };
}
const tickets = useQuery(
  computed(() =>
    ticketOptions(
      search.value,
      filteredStatusId.value === ALL_STATUSES ? "" : filteredStatusId.value,
      page.value,
      pageSize.value,
    ),
  ),
);
const ticketCount = useQuery(computed(() => ticketOptions("", "", 1, 20)));
watch([search, filteredStatusId, pageSize], () => {
  page.value = 1;
});

const data = computed(() =>
  enabled.value && !tickets.error.value && !statuses.error.value
    ? tickets.data.value
    : undefined,
);
const actions = computed<DropdownMenuItem[]>(() => [
  ...(data.value?.projectUrl
    ? [
        {
          label: tx("Apri progetto esterno"),
          icon: "i-lucide-external-link",
          to: data.value.projectUrl,
          target: "_blank",
          rel: "noopener noreferrer",
        },
      ]
    : []),
  ...(props.connection.hasCredential
    ? [
        {
          label: tx("Aggiorna ticket"),
          icon: "i-lucide-refresh-cw",
          disabled: tickets.isFetching.value || statuses.isFetching.value,
          onSelect: () => {
            void tickets.refetch();
            void ticketCount.refetch();
            void statuses.refetch();
          },
        },
      ]
    : []),
  ...(props.manages
    ? [
        {
          label: tx("Scollega associazione"),
          icon: "i-lucide-unlink",
          disabled: props.busy,
          onSelect: () => emit("disconnect"),
        },
      ]
    : []),
]);
watch(
  [
    ticketCount.data,
    ticketCount.error,
    ticketCount.isPending,
    enabled,
    interviewCount,
  ],
  ([result, error, pending, isEnabled, interviews]) => {
    emit("summary", {
      name: error ? null : result?.projectName || null,
      loading: isEnabled && pending,
      tickets: error ? null : (result?.total ?? null),
      interviews: props.canInterview ? interviews : null,
    });
  },
  { immediate: true },
);
const orderedTickets = computed(() => {
  const items = data.value?.items ?? [];
  const byId = new Set(items.map((item) => item.id));
  const childrenByParent = new Map<string, Ticket[]>();
  const roots: Ticket[] = [];
  for (const item of items) {
    if (item.parentId && byId.has(item.parentId)) {
      const list = childrenByParent.get(item.parentId) ?? [];
      list.push(item);
      childrenByParent.set(item.parentId, list);
    } else {
      roots.push(item);
    }
  }
  const ordered: Array<Ticket & { isGroupedChild?: boolean }> = [];
  for (const root of roots) {
    ordered.push(root);
    for (const child of childrenByParent.get(root.id) ?? []) {
      ordered.push({ ...child, isGroupedChild: true });
    }
  }
  return ordered;
});
const childCounts = computed(() => {
  const counts = new Map<string, number>();
  for (const item of orderedTickets.value) {
    if (item.isGroupedChild && item.parentId)
      counts.set(item.parentId, (counts.get(item.parentId) ?? 0) + 1);
  }
  return counts;
});
</script>
<template>
  <section :aria-label="tx('Progetto esterno')" class="min-w-0 ds-stack-field">
    <div
      v-if="$slots.context || (selected && !canInterview && actions.length)"
      class="flex flex-wrap items-center ds-gap-related"
      :class="$slots.context ? 'ds-pb-section' : undefined"
    >
      <slot name="context" />
      <div
        v-if="selected && !canInterview && actions.length"
        class="sm:ml-auto"
      >
        <UDropdownMenu
          :items="actions"
          :content="{ align: 'end' }"
          :ui="designUi.menu"
        >
          <UButton
            icon="i-lucide-chevron-down"
            :aria-label="tx('Azioni ticketing')"
            :disabled="busy"
          />
        </UDropdownMenu>
      </div>
    </div>
    <InterviewsList
      v-if="canInterview"
      ref="interviews"
      :project-id="projectId"
      :connection="connection"
      @count="interviewCount = $event"
    >
      <template #actions>
        <AppSplitButton
          v-if="selected"
          :label="tx('Nuovo ticket con intervista')"
          icon="i-lucide-plus"
          :items="actions"
          :menu-label="tx('Azioni ticketing')"
          :disabled="busy"
          :primary-disabled="!connection.hasCredential"
          @click="interviews?.open()"
        />
      </template>
    </InterviewsList>
    <AppSection
      class="ds-stack-section"
      variant="framed"
      :aria-label="tx('Ticket assegnati a me')"
    >
      <AppNotice
        v-if="tickets.error.value || statuses.error.value"
        :trigger="tickets.error.value || statuses.error.value"
        color="error"
        :title="formatActionError(tickets.error.value || statuses.error.value)"
        :actions="[
          {
            label: tx('Riprova caricamento'),
            onClick: () => {
              void tickets.refetch();
              void statuses.refetch();
            },
          },
        ]"
      />
      <p v-if="!connection.hasCredential" class="ds-type-body ds-text-muted">
        {{
          tx(
            "Collega la tua chiave personale in Integrazioni dell’organizzazione per consultare i ticket.",
          )
        }}
      </p>
      <AppToolbar>
        <h3 class="ds-type-component ds-font-semibold">
          {{ tx("Ticket assegnati a me") }}
        </h3>
        <AppSelectMenu
          v-if="connection.hasCredential"
          v-model="statusId"
          :filter-label="tx('Stato')"
          :items="statusOptions"
          :loading="statuses.isFetching.value"
          :disabled="!!statuses.error.value"
          :aria-label="tx('Stato del ticket')"
          class="w-full sm:w-fit sm:ds-max-w-filter"
        />
        <AppSearch
          v-if="connection.hasCredential"
          v-model="searchInput"
          @search="search = $event"
          :placeholder="tx('Cerca nei titoli dei ticket')"
        />
      </AppToolbar>
      <AppDataTable
        fixed
        :data="orderedTickets"
        :search="false"
        :paginate="false"
        :loading="tickets.isFetching.value"
        :aria-label="tx('Ticket assegnati a me')"
        :columns="[
          {
            accessorKey: 'subject',
            header: tx('Titolo'),
            meta: { class: { th: 'ds-column-request' } },
          },
          {
            accessorKey: 'status',
            header: tx('Stato'),
            meta: { class: { th: 'ds-column-status' } },
          },
          {
            accessorKey: 'updatedAt',
            header: tx('Aggiornato'),
            meta: { class: { th: 'ds-column-updated' } },
          },
          {
            id: 'actions',
            header: tx('Azioni'),
            meta: { class: { th: 'ds-column-actions' } },
          },
        ]"
      >
        <template #subject-cell="{ row }">
          <div class="flex min-w-0 items-start ds-gap-related">
            <UIcon
              v-if="row.original.isGroupedChild"
              name="i-lucide-corner-down-right"
              class="ds-size-icon-small shrink-0 ds-text-muted ds-mt-micro"
              aria-hidden="true"
            />
            <div class="min-w-0 flex-1 ds-stack-micro">
              <div class="flex flex-wrap items-center ds-gap-micro">
                <span
                  class="ds-font-semibold break-words ds-clamp-2"
                  :title="row.original.subject"
                >
                  {{ row.original.subject }}
                </span>
                <UBadge
                  v-if="childCounts.get(row.original.id)"
                  color="neutral"
                  variant="soft"
                >
                  {{
                    tx("Principale · {value0} sotto-task", {
                      value0: childCounts.get(row.original.id)!,
                    })
                  }}
                </UBadge>
                <span
                  v-if="childCounts.get(row.original.id)"
                  class="ds-type-metadata ds-text-muted break-words"
                >
                  #{{ row.original.id
                  }}<template v-if="row.original.priority">
                    · {{ row.original.priority }}</template
                  ></span
                >
              </div>
              <div
                v-if="!childCounts.get(row.original.id)"
                class="ds-type-metadata ds-text-muted break-words"
              >
                #{{ row.original.id
                }}<template v-if="row.original.priority">
                  · {{ row.original.priority }}</template
                ><template
                  v-if="!row.original.isGroupedChild && row.original.parentId"
                >
                  ·
                  {{
                    tx("Sotto-task di #{value0}", {
                      value0: row.original.parentId,
                    })
                  }}</template
                >
              </div>
            </div>
          </div>
        </template>
        <template #status-cell="{ row }">
          <AppStatusBadge icon="i-lucide-circle-dot" status="neutral">{{
            row.original.status
          }}</AppStatusBadge>
        </template>
        <template #actions-cell="{ row }"
          ><div class="flex flex-wrap items-center ds-gap-micro">
            <AppIconAction
              v-if="canInterview"
              icon="i-lucide-messages-square"
              @click="interviews?.open(row.original)"
              >{{ tx("Avvia intervista") }}</AppIconAction><AppIconAction
              icon="i-lucide-external-link"
              :to="row.original.url"
              target="_blank"
              rel="noopener noreferrer"
              >{{
                tx(ticketingLabels[connection.provider].open)
              }}</AppIconAction
            >
          </div></template
        >
        <template #updatedAt-cell="{ row }"
          ><span class="ds-type-metadata ds-text-muted">{{
            formatDate(row.original.updatedAt)
          }}</span></template
        >
      </AppDataTable>
      <AppTableFooter
        v-if="connection.hasCredential"
        :total="data ? data.total : 0"
        :has-more="data?.hasMore"
        :page="page"
        :page-size="pageSize"
        :busy="tickets.isFetching.value"
        @page="page = $event"
        @page-size="pageSize = $event"
      />
    </AppSection>
  </section>
</template>
