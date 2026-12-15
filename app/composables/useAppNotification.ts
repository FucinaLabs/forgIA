import type { ToastProps } from "@nuxt/ui";

export function useAppNotification() {
  const toast = useToast();
  const { tx } = useAppLocale();
  function show(options: {
    title?: string;
    description?: string;
    color?: string;
    icon?: string;
    actions?: ToastProps["actions"];
  }) {
    const rawTitle = options.title?.trim();
    const description = options.description
      ? tx(options.description)
      : undefined;
    if (!rawTitle && !description) return;
    const fallbackTitle =
      options.color === "error"
        ? "Errore"
        : options.color === "warning"
          ? "Attenzione"
          : options.color === "success"
            ? "Operazione completata"
            : "Informazione";
    const title = tx(rawTitle || fallbackTitle);
    return toast.add({
      id: `notice:${JSON.stringify([options.color, title, description])}`,
      title,
      description,
      color:
        options.color === "error"
          ? "error"
          : options.color === "success"
            ? "success"
            : options.color === "warning"
              ? "warning"
              : "info",
      icon:
        options.icon ||
        (options.color === "success"
          ? "i-lucide-circle-check"
          : options.color === "error"
            ? "i-lucide-circle-alert"
            : "i-lucide-info"),
      duration: options.color === "error" ? 15000 : 6000,
      type: options.color === "error" ? "foreground" : "background",
      orientation: options.color === "error" ? "horizontal" : "vertical",
      actions: [
        ...(options.actions || []).map((action) => ({
          ...action,
          color: "neutral" as const,
          variant: "soft" as const,
          closeOnClick: true,
        })),
        ...(options.color === "error"
          ? [
              {
                label: tx("Copia"),
                icon: "i-lucide-copy",
                color: "neutral" as const,
                variant: "ghost" as const,
                closeOnClick: false,
                onClick: () => {
                  void navigator.clipboard
                    ?.writeText([title, description].filter(Boolean).join("\n"))
                    .catch(() => {});
                },
              },
            ]
          : []),
      ],
      close: { color: "neutral", variant: "ghost" },
      class:
        options.color === "error"
          ? "forgia-notification forgia-notification-error"
          : "forgia-notification",
    });
  }
  return { show, clear: toast.clear };
}
