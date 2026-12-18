import { useQuery } from "@tanstack/vue-query";
import { z } from "zod";
import { projectResourceOptions } from "~/queries/projects";
import { clientDetailOptions } from "~/queries/clients";
export function useNavigationContext() {
  const route = useRoute();
  const { identity } = useIdentity();
  const request = useOrganizationFetch();
  const scope = useOrganizationScope();
  const resourceId = (kind: string) => {
    const match = route.path.match(new RegExp(`^/${kind}/([^/]+)$`));
    return match && z.uuid().safeParse(match[1]).success ? match[1]! : "";
  };
  const projectId = computed(() => resourceId("projects"));
  const clientPageId = computed(() => resourceId("clients"));
  const projectQuery = useQuery(
    computed(() => ({
      ...projectResourceOptions(scope, projectId.value, "detail", request),
      enabled: identity.value?.state === "authenticated" && !!projectId.value,
      refetchOnMount: false,
    })),
  );
  const clientQuery = useQuery(
    computed(() => ({
      ...clientDetailOptions(scope, clientPageId.value, request),
      enabled:
        identity.value?.state === "authenticated" && !!clientPageId.value,
      refetchOnMount: false,
    })),
  );
  onServerPrefetch(async () => {
    if (identity.value?.state !== "authenticated") return;
    if (projectId.value) await projectQuery.suspense().catch(() => undefined);
    if (clientPageId.value) await clientQuery.suspense().catch(() => undefined);
  });
  const project = computed(() =>
    projectId.value &&
    !projectQuery.error.value &&
    projectQuery.data.value?.id === projectId.value
      ? projectQuery.data.value
      : undefined,
  );
  const client = computed(() => {
    if (project.value)
      return {
        id: project.value.clientId,
        name: project.value.clientName,
        hasPhoto: project.value.clientHasPhoto,
        revision: project.value.clientRevision,
      };
    if (
      clientPageId.value &&
      !clientQuery.error.value &&
      clientQuery.data.value?.id === clientPageId.value
    )
      return clientQuery.data.value;
    return undefined;
  });
  return {
    project,
    client,
    clientDetail: computed(() =>
      clientPageId.value &&
      !clientQuery.error.value &&
      clientQuery.data.value?.id === clientPageId.value
        ? clientQuery.data.value
        : undefined,
    ),
  };
}
