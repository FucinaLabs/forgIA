import { useQuery } from "@tanstack/vue-query";
import { accessOverviewOptions } from "~/queries/access";
import { isAccessError } from "~/utils/errors";

export function useGlobalAccess() {
  const { identity, refreshIdentity } = useIdentity();
  const request = useOrganizationFetch();
  const actorId = useOrganizationScope();
  const allowed = computed(
    () =>
      identity.value?.state === "authenticated" &&
      identity.value.user?.isAdmin === true,
  );
  const query = useQuery(
    computed(() => ({
      ...accessOverviewOptions(actorId, request),
      enabled: allowed.value,
    })),
  );
  onServerPrefetch(async () => {
    if (allowed.value) await query.suspense().catch(() => undefined);
  });
  watch(query.error, (error) => {
    if (isAccessError(error)) void refreshIdentity().catch(() => undefined);
  });
  return {
    ...query,
    data: computed(() =>
      allowed.value && !isAccessError(query.error.value)
        ? query.data.value
        : undefined,
    ),
  };
}
