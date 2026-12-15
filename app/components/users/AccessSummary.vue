<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import type {
  RoleAssignments,
  RoleAssignmentsInput,
} from "#shared/types/assignments";
import { formatActionError } from "~/utils/errors";
const props = defineProps<{ id: string; busy: boolean; error?: string }>();
const emit = defineEmits<{ save: [input: RoleAssignmentsInput]; cancel: [] }>();
const { tx } = useAppLocale();
const request = useOrganizationFetch();
const scope = useOrganizationScope();
const {
  data,
  error: readError,
  isPending,
  refetch,
} = useQuery(
  computed(() => ({
    queryKey: ["person-roles", scope, props.id],
    staleTime: 0,
    gcTime: 0,
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      request<RoleAssignments>(
        `/api/admin/people/${encodeURIComponent(props.id)}/roles`,
        { signal, retry: 0 },
      ),
  })),
);
</script>
<template>
  <AppNotice
    v-if="readError"
    :trigger="readError"
    :title="formatActionError(readError)"
    color="error"
    :actions="[{ label: tx('Riprova caricamento'), onClick: () => refetch() }]"
  />
  <p v-if="isPending" role="status">{{ tx("Caricamento…") }}</p>
  <AccessPersonEditor
    v-if="data && !readError"
    :key="data.assignments.version"
    :data="data"
    :busy="busy"
    :error="error || ''"
    @save="emit('save', $event)"
    @cancel="emit('cancel')"
  />
</template>
