import {
  QueryClient,
  VueQueryPlugin,
  dehydrate,
  hydrate,
  type DehydratedState,
} from "@tanstack/vue-query";

export default defineNuxtPlugin((nuxt) => {
  // Never share a QueryClient between SSR requests.
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        retry: false,
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
      },
      mutations: { retry: false, networkMode: "always", gcTime: 0 },
    },
  });
  const transfer = useState<DehydratedState | null>("vue-query", () => null);
  nuxt.vueApp.use(VueQueryPlugin, { queryClient });

  if (import.meta.server) {
    nuxt.hook("app:rendered", () => {
      transfer.value = dehydrate(queryClient, {
        shouldDehydrateQuery: (query) =>
          query.state.status === "success" && query.meta?.ssr === true,
        shouldDehydrateMutation: () => false,
      });
    });
  } else {
    if (transfer.value) hydrate(queryClient, transfer.value);
    transfer.value = null;
  }

  return { provide: { queryClient } };
});
