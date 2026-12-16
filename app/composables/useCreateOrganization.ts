import { useMutation } from "@tanstack/vue-query";

export function useCreateOrganization() {
  const request = useRequestFetch();
  const { refreshIdentity } = useIdentity();
  const { $queryClient } = useNuxtApp();
  return useMutation({
    mutationFn: (input: { name: string; description: string }) =>
      request<{ id: string }>("/api/organizations", {
        method: "POST",
        body: input,
        retry: 0,
      }),
    onSuccess: async () => {
      await $queryClient.invalidateQueries({ queryKey: ["admin"] });
      await refreshIdentity();
    },
  });
}
