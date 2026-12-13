/** Pin each mounted page's reads and writes to its company, including requests from older tabs. */
export function useCompanyFetch() {
  const request = useRequestFetch();
  const identity = useState<import("#shared/types/identity").Identity | null>(
    "identity",
  );
  const companyId = identity.value?.companyId;
  const scoped: typeof request = ((
    url: Parameters<typeof request>[0],
    options?: Parameters<typeof request>[1],
  ) => {
    const headers = new Headers(options?.headers);
    if (companyId) headers.set("x-forgia-company", companyId);
    return request(url, { ...options, headers });
  }) as typeof request;
  return scoped;
}
export function useCompanyScope() {
  const identity = useState<import("#shared/types/identity").Identity | null>(
    "identity",
  );
  return `${identity.value?.companyId || "default"}:${identity.value?.user?.id || "anonymous"}`;
}
