import { useMutation, useQuery } from "@tanstack/vue-query";
import type {
  ClientFields,
  ClientListInput,
  ClientUpdateInput,
} from "#shared/types/clients";
import { clientListOptions, clientDetailOptions } from "~/queries/clients";

export function useClients(input: Ref<ClientListInput>) {
  const context = useResourceContext();
  const query = useQuery(
    computed(() => ({
      ...clientListOptions(context.actorId.value, input.value, context.request),
      enabled: context.enabled.value,
    })),
  );
  onServerPrefetch(async () => {
    if (context.enabled.value) await query.suspense().catch(() => undefined);
  });
  watch(query.error, context.readFailed);
  const create = useMutation({
    mutationFn: (input: ClientFields) =>
      context.request<{ id: string }>("/api/clients", {
        method: "POST",
        body: input,
        retry: 0,
      }),
    onSuccess: context.invalidate,
    onError: context.failed,
  });
  return {
    ...query,
    data: computed(() =>
      context.enabled.value && !query.error.value
        ? query.data.value
        : undefined,
    ),
    create,
  };
}

export function useClient(id: Ref<string>) {
  const context = useResourceContext();
  const query = useQuery(
    computed(() => ({
      ...clientDetailOptions(context.actorId.value, id.value, context.request),
      enabled: context.enabled.value,
    })),
  );
  onServerPrefetch(async () => {
    if (context.enabled.value) await query.suspense().catch(() => undefined);
  });
  watch(query.error, context.readFailed);
  const update = useMutation({
    mutationFn: (input: ClientUpdateInput) =>
      context.request(`/api/clients/${encodeURIComponent(id.value)}`, {
        method: "PATCH",
        body: input,
        retry: 0,
      }),
    onSuccess: context.invalidate,
    onError: context.failed,
  });
  const changeState = useMutation({
    mutationFn: (input: {
      action: "delete" | "restore" | "purge";
      revision: number;
    }) =>
      context.request(
        `/api/clients/${encodeURIComponent(id.value)}/${input.action}`,
        {
          method: "POST",
          body: { revision: input.revision },
          retry: 0,
        },
      ),
    onSuccess: context.invalidate,
    onError: context.failed,
  });
  return {
    ...query,
    data: computed(() =>
      context.enabled.value && !query.error.value
        ? query.data.value
        : undefined,
    ),
    update,
    changeState,
  };
}
