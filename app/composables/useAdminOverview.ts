import { useQuery } from "@tanstack/vue-query";
import { adminOverviewOptions } from "~/queries/admin";
import { isAccessError } from "~/utils/errors";

export function useAdminOverview() {
  const { identity, refreshIdentity } = useIdentity();
  const request = useOrganizationFetch();
  const actorId = useOrganizationScope();
  const query = useQuery(
    computed(() => ({
      ...adminOverviewOptions(actorId, request),
      enabled:
        identity.value?.state === "authenticated" &&
        identity.value.user?.isAdmin === true,
    })),
  );

  onServerPrefetch(async () => {
    if (
      identity.value?.state === "authenticated" &&
      identity.value.user?.isAdmin
    )
      await query.suspense().catch(() => undefined);
  });

  watch(query.error, (error) => {
    if (isAccessError(error)) void refreshIdentity().catch(() => undefined);
  });

  return {
    ...query,
    data: computed(() =>
      identity.value?.state === "authenticated" &&
      identity.value.user?.isAdmin &&
      !isAccessError(query.error.value)
        ? query.data.value
        : undefined,
    ),
  };
}
