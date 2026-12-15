import { clientKeys } from "~/queries/clients";
import { projectKeys } from "~/queries/projects";
import { isAccessError } from "~/utils/errors";

/** Clients and projects share visibility and must invalidate each other. */
export function useResourceContext() {
  const { identity, refreshIdentity } = useIdentity();
  const { $queryClient } = useNuxtApp();
  const scope = useOrganizationScope();
  const actorId = computed(() => scope);
  const enabled = computed(() => identity.value?.state === "authenticated");
  const request = useOrganizationFetch();
  async function invalidate() {
    await Promise.all([
      $queryClient.invalidateQueries({ queryKey: clientKeys.all(scope) }),
      $queryClient.invalidateQueries({ queryKey: projectKeys.all(scope) }),
    ]);
  }
  async function failed(error: unknown) {
    if (isAccessError(error)) await refreshIdentity().catch(() => undefined);
    // Local roles can change without altering global identity. Re-read resources;
    // consumers hide unauthorized data while retaining drafts on conflicts.
    await invalidate();
  }
  function readFailed(error: unknown) {
    if (isAccessError(error)) void refreshIdentity().catch(() => undefined);
  }
  return { actorId, enabled, request, invalidate, failed, readFailed };
}
