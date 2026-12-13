import { formatActionError } from "~/utils/errors";

export function useAction() {
  const busy = ref(false);
  const error = ref("");
  async function run<T>(action: () => Promise<T>) {
    if (busy.value) return;
    busy.value = true;
    error.value = "";
    try {
      return await action();
    } catch (cause: unknown) {
      error.value = formatActionError(cause);
      return undefined;
    } finally {
      busy.value = false;
    }
  }
  return { run, busy, error };
}
