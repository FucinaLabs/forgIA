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
    const title = options.title ? tx(options.title) : undefined;
    const description = options.description
      ? tx(options.description)
      : undefined;
    if (!title && !description) return;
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
      duration: 6000,
      type: options.color === "error" ? "foreground" : "background",
      actions: options.actions?.map((action) => ({
        ...action,
        color: "neutral",
        variant: "soft",
        closeOnClick: true,
      })),
      close: { color: "neutral", variant: "ghost" },
      class: "forgia-notification",
    });
  }
  return { show, clear: toast.clear };
}
