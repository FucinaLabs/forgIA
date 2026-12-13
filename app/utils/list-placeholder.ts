/** Retain rows only during filter/page changes within the same authorized scope. Errors are hidden by domain composables. */
export function sameListScope(
  previous: readonly unknown[] | undefined,
  current: readonly unknown[],
) {
  if (
    !previous ||
    JSON.stringify(previous.slice(0, 3)) !== JSON.stringify(current.slice(0, 3))
  )
    return false;
  const before = previous[3] as
    | { state?: string; clientId?: string; ticketingSystemId?: string }
    | undefined;
  const after = current[3] as
    | { state?: string; clientId?: string; ticketingSystemId?: string }
    | undefined;
  return (
    before?.state === after?.state &&
    before?.clientId === after?.clientId &&
    before?.ticketingSystemId === after?.ticketingSystemId
  );
}
