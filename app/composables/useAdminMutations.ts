import { useMutation } from "@tanstack/vue-query";
import type { InstanceSettingsInput } from "#shared/types/identity";
import { adminKeys } from "~/queries/admin";
import { isAccessError } from "~/utils/errors";

export function useAdminMutations() {
  const request = useOrganizationFetch();
  const { refreshIdentity } = useIdentity();
  const { $queryClient } = useNuxtApp();
  const actorId = useOrganizationScope();
  const invalidate = () =>
    $queryClient.invalidateQueries({ queryKey: adminKeys.all(actorId) });
  async function recheckAccess(error: unknown) {
    if (isAccessError(error)) await refreshIdentity().catch(() => undefined);
  }

  const administration = useMutation({
    mutationFn: (input: { personId: string; isAdmin: boolean }) =>
      request(`/api/admin/people/${input.personId}/admin`, {
        method: "POST",
        body: { isAdmin: input.isAdmin },
        retry: 0,
      }),
    onSuccess: invalidate,
    onError: recheckAccess,
  });
  const settings = useMutation({
    mutationFn: (input: Partial<InstanceSettingsInput>) =>
      request("/api/admin/settings", {
        method: "PATCH",
        body: input,
        retry: 0,
      }),
    onSuccess: async () => {
      await invalidate();
      await refreshIdentity();
    },
    onError: recheckAccess,
  });

  return { administration, settings };
}
