import type { Identity } from "#shared/types/identity";

function scope(identity: Identity | null) {
  return JSON.stringify([
    identity?.organizationId,
    identity?.state,
    identity?.user?.id,
    identity?.user?.isAdmin,
    identity?.user?.isInstallationAdmin,
    identity?.user?.twoFactorEnabled,
    identity?.capabilities,
    identity?.preview?.actor.id,
  ]);
}

export function useIdentity() {
  const identity = useState<Identity | null>("identity", () => null);
  const sequence = useState("identity-request-sequence", () => 0);
  const request = useRequestFetch();
  const companyCookie = useCookie<string | null>("forgia-organization", {
    sameSite: "lax",
    maxAge: 31536000,
  });
  const { $queryClient } = useNuxtApp();
  function clearIdentity() {
    sequence.value++;
    $queryClient.clear();
    identity.value = null;
  }
  async function refreshIdentity(organizationId?: string) {
    const version = ++sequence.value;
    const previousOrganizationId = identity.value?.organizationId;
    const requestedOrganizationId = organizationId || previousOrganizationId;
    try {
      const current = await request<Identity>("/api/identity", {
        retry: 0,
        headers: requestedOrganizationId
          ? { "x-forgia-organization": requestedOrganizationId }
          : {},
      });
      // A response from before logout or a newer navigation must not restore old state.
      if (version !== sequence.value) {
        if (identity.value) return identity.value;
        throw new Error("Identity request superseded");
      }
      if (scope(current) !== scope(identity.value)) $queryClient.clear();
      identity.value = current;
      if (
        current.organizationId &&
        current.organizationId !== previousOrganizationId
      )
        companyCookie.value = current.organizationId;
      return current;
    } catch (error) {
      if (version === sequence.value) clearIdentity();
      throw error;
    }
  }
  return { identity: readonly(identity), refreshIdentity, clearIdentity };
}
