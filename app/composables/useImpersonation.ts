import { formatActionError } from "~/utils/errors";

export function useImpersonation() {
  const request = useOrganizationFetch();
  const { identity, refreshIdentity } = useIdentity();
  const notice = useAppNotification();
  const router = useRouter();
  const busy = ref(false);
  async function start(targetId: string) {
    if (busy.value) return;
    busy.value = true;
    try {
      await request("/api/impersonation/start", {
        method: "POST",
        body: { targetId },
        retry: 0,
      });
      await refreshIdentity();
      await router.replace("/");
    } catch (error) {
      notice.show({ title: formatActionError(error), color: "error" });
    } finally {
      busy.value = false;
    }
  }
  async function startRole(
    scope: "installation" | "company" | "client" | "project",
    id: string,
  ) {
    if (busy.value) return;
    busy.value = true;
    try {
      await request("/api/impersonation/role", {
        method: "POST",
        body: { scope, id },
        retry: 0,
      });
      await refreshIdentity();
      await router.replace("/");
    } catch (error) {
      notice.show({ title: formatActionError(error), color: "error" });
    } finally {
      busy.value = false;
    }
  }
  async function stop() {
    if (busy.value || !identity.value?.preview) return;
    busy.value = true;
    try {
      await request("/api/impersonation/stop", {
        method: "POST",
        body: {},
        retry: 0,
      });
      await refreshIdentity();
      await router.replace("/users");
    } catch (error) {
      notice.show({ title: formatActionError(error), color: "error" });
    } finally {
      busy.value = false;
    }
  }
  return { start, startRole, stop, busy };
}
