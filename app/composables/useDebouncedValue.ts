/** Shared delay for interactive filters. Never use for secrets or write commands. */
export function useDebouncedValue<T extends string | number | boolean | null>(
  source: Ref<T>,
  delay = 300,
) {
  const value = ref(source.value) as Ref<T>;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function flush() {
    clearTimeout(timer);
    value.value = source.value;
  }
  watch(source, () => {
    clearTimeout(timer);
    timer = setTimeout(flush, delay);
  });
  onScopeDispose(() => clearTimeout(timer));
  return { value, flush };
}
