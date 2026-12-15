/** Pin each mounted page's reads and writes to its company, including requests from older tabs. */
export function useOrganizationFetch() {
  const request = useRequestFetch();
  const identity = useState<import("#shared/types/identity").Identity | null>(
    "identity",
  );
  const organizationId = identity.value?.organizationId;
  const scoped: typeof request = ((
    url: Parameters<typeof request>[0],
    options?: Parameters<typeof request>[1],
  ) => {
    const headers = new Headers(options?.headers);
    if (organizationId) {
      headers.delete("x-forgia-company");
      headers.set("x-forgia-organization", organizationId);
    }
    return request(url, { ...options, headers });
  }) as typeof request;
  return scoped;
}
export function useOrganizationScope() {
  const identity = useState<import("#shared/types/identity").Identity | null>(
    "identity",
  );
  return `${identity.value?.organizationId || "default"}:${identity.value?.user?.id || "anonymous"}`;
}
