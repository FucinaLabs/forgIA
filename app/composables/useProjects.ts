import { useMutation, useQuery } from "@tanstack/vue-query";
import type {
  ProjectCreateInput,
  ProjectListInput,
  ProjectUpdateInput,
} from "#shared/types/projects";
import {
  projectListOptions,
  projectResourceOptions,
  projectSearchOptions,
  type ProjectResources,
} from "~/queries/projects";
export function useProjects(input: Ref<ProjectListInput>) {
  const context = useResourceContext();
  const query = useQuery(
    computed(() => ({
      ...projectListOptions(
        context.actorId.value,
        input.value,
        context.request,
      ),
      enabled: context.enabled.value,
    })),
  );
  onServerPrefetch(async () => {
    if (context.enabled.value) await query.suspense().catch(() => undefined);
  });
  watch(query.error, context.readFailed);
  const create = useMutation({
    mutationFn: (input: ProjectCreateInput) =>
      context.request<{ id: string }>("/api/projects", {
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
export function useProjectResource<Area extends keyof ProjectResources>(
  id: Ref<string>,
  area: Area,
) {
  const context = useResourceContext();
  const query = useQuery(
    computed(() => ({
      ...projectResourceOptions(
        context.actorId.value,
        id.value,
        area,
        context.request,
      ),
      enabled: context.enabled.value,
    })),
  );
  onServerPrefetch(async () => {
    if (context.enabled.value) await query.suspense().catch(() => undefined);
  });
  watch(query.error, context.readFailed);
  return {
    ...query,
    data: computed(() =>
      context.enabled.value && !query.error.value
        ? query.data.value
        : undefined,
    ),
  };
}
export function useProjectSearch(
  kind: "clients",
  id: Ref<string> = ref(""),
  permitted: Ref<boolean> = ref(true),
) {
  const context = useResourceContext();
  const input = ref({ q: "", page: 1 });
  const query = useQuery(
    computed(() => ({
      ...projectSearchOptions(
        context.actorId.value,
        kind,
        id.value,
        input.value,
        context.request,
      ),
      enabled: context.enabled.value && permitted.value,
    })),
  );
  onServerPrefetch(async () => {
    if (context.enabled.value && permitted.value)
      await query.suspense().catch(() => undefined);
  });
  watch(query.error, context.readFailed);
  return {
    ...query,
    input,
    data: computed(() =>
      context.enabled.value && !query.error.value
        ? query.data.value
        : undefined,
    ),
  };
}
type ProjectCommand =
  | { kind: "update"; input: ProjectUpdateInput }
  | {
      kind: "state";
      action: "archive" | "reactivate" | "delete" | "restore" | "purge";
      revision: number;
    }
  | { kind: "transfer"; input: { revision: number; clientId: string } }
  | {
      kind: "person";
      action: "add" | "exclude";
      input: {
        revision: number;
        personId: string;
        confirmReadmission: boolean;
      };
    }
  | {
      kind: "admin";
      input: { revision: number; personId: string; isProjectAdmin: boolean };
    };
export function useProjectCommand(id: Ref<string>) {
  const context = useResourceContext();
  return useMutation({
    mutationFn: (command: ProjectCommand) => {
      const base = `/api/projects/${encodeURIComponent(id.value)}`;
      switch (command.kind) {
        case "update":
          return context.request(base, {
            method: "PATCH",
            body: command.input,
            retry: 0,
          });
        case "state":
          return context.request(`${base}/${command.action}`, {
            method: "POST",
            body: { revision: command.revision },
            retry: 0,
          });
        case "transfer":
          return context.request(`${base}/transfer`, {
            method: "POST",
            body: command.input,
            retry: 0,
          });
        case "person":
          return context.request(`${base}/people/${command.action}`, {
            method: "POST",
            body: command.input,
            retry: 0,
          });
        case "admin":
          return context.request(`${base}/admin`, {
            method: "POST",
            body: command.input,
            retry: 0,
          });
      }
    },
    onSuccess: context.invalidate,
    onError: context.failed,
  });
}
