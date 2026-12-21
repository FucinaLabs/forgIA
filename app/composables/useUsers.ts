import { useQuery } from "@tanstack/vue-query";
import type {
  RoleCatalog,
  RoleReference,
  RolePeople,
} from "#shared/types/users";
import { accessKeys } from "~/queries/access";
import { isAccessError, formatActionError } from "~/utils/errors";

export function useRoles() {
  const request = useOrganizationFetch();
  const scope = useOrganizationScope();
  const { identity, refreshIdentity } = useIdentity();
  const notice = useAppNotification();
  const allowed = computed(
    () =>
      identity.value?.state === "authenticated" &&
      identity.value.user?.isAdmin === true,
  );
  const query = useQuery({
    queryKey: [...accessKeys.all(scope), "roles"],
    queryFn: ({ signal }) =>
      request<RoleCatalog>("/api/admin/roles", {
        signal,
        retry: 0,
      }),
    enabled: allowed,
    meta: { ssr: true },
  });
  onServerPrefetch(async () => {
    if (allowed.value) await query.suspense().catch(() => undefined);
  });
  async function failed(error: unknown) {
    if (isAccessError(error)) {
      if (import.meta.client)
        notice.show({ title: formatActionError(error), color: "error" });
      await refreshIdentity().catch(() => undefined);
    }
  }
  watch(query.error, (error) => {
    if (error) void failed(error);
  });
  return {
    ...query,
    data: computed(() =>
      allowed.value && !query.error.value ? query.data.value : undefined,
    ),
  };
}
export function useRolePeople(role: Ref<RoleReference | undefined>) {
  const hydrationReady = useHydrationReady();
  const request = useOrganizationFetch();
  const scope = useOrganizationScope();
  const { identity, refreshIdentity } = useIdentity();
  const allowed = computed(
    () =>
      identity.value?.state === "authenticated" &&
      identity.value.user?.isAdmin === true,
  );
  const query = useQuery(
    computed(() => {
      const selected = role.value;
      return {
        queryKey: [
          ...accessKeys.all(scope),
          "role-people",
          selected?.scope,
          selected?.id,
        ],
        staleTime: 0,
        gcTime: 0,
        queryFn: ({ signal }: { signal: AbortSignal }) =>
          request<RolePeople>(
            `/api/admin/roles/${selected!.scope}/${encodeURIComponent(selected!.id)}/people`,
            { signal, retry: 0 },
          ),
        enabled: hydrationReady.value && allowed.value && !!selected,
      };
    }),
  );
  watch(query.error, (error) => {
    if (isAccessError(error)) void refreshIdentity().catch(() => undefined);
  });
  return {
    ...query,
    data: computed(() =>
      allowed.value &&
      role.value &&
      !query.error.value &&
      query.data.value?.role.id === role.value.id &&
      query.data.value.role.scope === role.value.scope
        ? query.data.value
        : undefined,
    ),
  };
}
