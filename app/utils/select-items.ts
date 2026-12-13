/** Sort displayed labels without mutating options, values or group boundaries. */
export function sortSelectItems<T>(
  items: readonly T[],
  locale: string,
  labelKey = "label",
): T[] {
  const collator = new Intl.Collator(locale, {
    sensitivity: "base",
    numeric: true,
  });
  const label = (item: T) =>
    item !== null && typeof item === "object"
      ? String((item as Record<string, unknown>)[labelKey] ?? "")
      : String(item ?? "");
  const result: T[] = [];
  let group: T[] = [];
  const flush = () => {
    result.push(...group.sort((a, b) => collator.compare(label(a), label(b))));
    group = [];
  };
  for (const item of items) {
    if (Array.isArray(item)) {
      flush();
      result.push(sortSelectItems(item, locale, labelKey) as T);
    } else if (
      item &&
      typeof item === "object" &&
      ["label", "separator"].includes(
        String((item as Record<string, unknown>).type),
      )
    ) {
      flush();
      result.push(item);
    } else group.push(item);
  }
  flush();
  return result;
}
