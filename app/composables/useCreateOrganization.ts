import { useMutation } from "@tanstack/vue-query";

export function useCreateOrganization() {
  const request = useRequestFetch();
  const { refreshIdentity } = useIdentity();
  const { $queryClient } = useNuxtApp();
  return useMutation({
    mutationFn: (name: string) =>
      request<{ id: string }>("/api/organizations", {
        method: "POST",
        body: { name },
        retry: 0,
      }),
    onSuccess: async () => {
      await $queryClient.invalidateQueries({ queryKey: ["admin"] });
      await refreshIdentity();
    },
  });
}
