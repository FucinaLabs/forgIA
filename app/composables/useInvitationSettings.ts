import { useQuery } from "@tanstack/vue-query";
import { invitationSettingsOptions } from "~/queries/access";
import { isAccessError } from "~/utils/errors";

export function useInvitationSettings() {
  const { identity, refreshIdentity } = useIdentity();
  const request = useOrganizationFetch();
  const actorId = useOrganizationScope();
  const router = useRouter();
  const allowed = computed(
    () =>
      identity.value?.state === "authenticated" &&
      identity.value.capabilities.includes("people.invite"),
  );
  const query = useQuery(
    computed(() => ({
      ...invitationSettingsOptions(actorId, request),
      enabled: allowed.value,
    })),
  );
  watch(allowed, (value) => {
    if (!value) void router.replace("/");
  });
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
