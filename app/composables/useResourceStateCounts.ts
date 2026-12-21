import { useQueries } from "@tanstack/vue-query";
import { clientListOptions } from "~/queries/clients";
import { projectListOptions } from "~/queries/projects";

/** Counts use the same scoped, authorized list queries as the resource tables. */
export function useResourceStateCounts(
  kind: "clients" | "projects",
  input: ComputedRef<{ q: string; clientId?: string }>,
) {
  const context = useResourceContext();
  const states =
    kind === "clients"
      ? (["active", "trash"] as const)
      : (["active", "archived", "trash"] as const);
  const queries = useQueries({
    queries: computed(() =>
      states.map((state) => ({
        ...(kind === "clients"
          ? clientListOptions(
              context.actorId.value,
              {
                state: state === "trash" ? "trash" : "active",
                q: input.value.q,
                page: 1,
                pageSize: 10,
              },
              context.request,
            )
          : projectListOptions(
              context.actorId.value,
              {
                state,
                q: input.value.q,
                clientId: input.value.clientId,
                page: 1,
                pageSize: 10,
              },
              context.request,
            )),
        enabled: context.enabled.value,
      })),
    ),
  });
  // A later child prefetch (e.g. favorites) can finish after the tabs render.
  // Resolve pending counts before rendering the badges and dehydrating the cache.
  onServerPrefetch(async () => {
    if (!context.enabled.value) return;
    await Promise.all(
      queries.value
        .filter((result) => result.isPending)
        .map((result) => result.refetch({ cancelRefetch: false })),
    );
  });
  return computed(
    () =>
      Object.fromEntries(
        states.map((state, index) => {
          const result = queries.value[index];
          return [
            state,
            context.enabled.value &&
            !result?.isError &&
            !result?.isPlaceholderData
              ? result?.data?.total
              : undefined,
          ];
        }),
      ) as Record<string, number | undefined>,
  );
}
