export default defineAppConfig({
  ui: {
    colors: { primary: "forgia", neutral: "slate" },
    tabs: {
      defaultVariants: { variant: "pill", color: "neutral" },
      slots: {
        list: "gap-2 bg-[var(--forgia-raised)] p-1",
        trigger: "forgia-tab cursor-pointer",
      },
      variants: {
        size: { md: { trigger: "ds-tab ds-control" } },
      },
      compoundVariants: [
        {
          variant: "pill",
          class: {
            indicator: "bg-[var(--forgia-panel)] ring-1 ring-default",
            trigger:
              "data-[state=active]:text-highlighted in-[[data-slot=list]:not(:has([data-slot=indicator]))]:data-[state=active]:before:bg-[var(--forgia-panel)]",
          },
        },
      ],
    },
    button: {
      slots: {
        base: "forgia-action ds-control cursor-pointer disabled:cursor-not-allowed",
      },
      compoundVariants: [
        {
          variant: "link",
          class: { base: "ds-link" },
        },
        {
          color: "primary",
          variant: ["outline", "ghost", "link"],
          class: { base: "ds-action-text" },
        },
        {
          color: "primary",
          variant: ["soft", "subtle"],
          class: { base: "ds-action-soft" },
        },
        {
          color: "primary",
          variant: "solid",
          class: { base: "ds-action-solid" },
        },
      ],
    },
    badge: {
      slots: { base: "ds-badge" },
      compoundVariants: [
        { color: "primary", variant: ["outline"], class: "ds-action-text" },
        {
          color: "primary",
          variant: ["soft", "subtle"],
          class: "ds-action-soft",
        },
        ...(["success", "warning", "error", "info", "neutral"] as const).map(
          (color) => ({
            color,
            class: `ds-status-${color === "error" ? "danger" : color}`,
          }),
        ),
      ],
    },
    input: {
      slots: {
        base: "forgia-field ds-field ring-[var(--forgia-border-strong)]",
      },
      variants: { variant: { outline: "bg-[var(--forgia-input)]" } },
    },
    select: {
      slots: {
        value: "min-w-0 flex-1 text-start",
        placeholder: "text-start",
        base: "forgia-field ds-field cursor-pointer ring-[var(--forgia-border-strong)]",
        item: "forgia-menu-item ds-menu-item",
        content: "ds-menu",
      },
      variants: { variant: { outline: "bg-[var(--forgia-input)]" } },
    },
    selectMenu: {
      slots: {
        value: "min-w-0 flex-1 text-start",
        base: "forgia-field ds-field cursor-pointer ring-[var(--forgia-border-strong)]",
        item: "forgia-menu-item ds-menu-item",
        content: "ds-menu",
      },
      variants: { variant: { outline: "bg-[var(--forgia-input)]" } },
    },
    textarea: {
      slots: { base: "forgia-field ds-field" },
      variants: { variant: { outline: "bg-[var(--forgia-input)]" } },
    },
    dropdownMenu: {
      slots: {
        item: "forgia-menu-item ds-menu-item cursor-pointer",
        content: "ds-menu",
      },
    },
    contextMenu: {
      slots: {
        content: "ds-menu",
        item: "forgia-menu-item ds-menu-item cursor-pointer",
      },
    },
    checkbox: { slots: { base: "ds-choice", root: "ds-choice-row" } },
    switch: { slots: { base: "ds-choice" } },
    avatar: { slots: { root: "ds-avatar" } },
    modal: {
      slots: {
        content: "ds-dialog",
        header: "ds-dialog-header",
        body: "ds-dialog-body",
        footer: "ds-dialog-footer",
        overlay: "bg-[var(--ds-overlay)]",
      },
    },
    slideover: {
      slots: {
        wrapper: "min-w-0 flex-1",
        close: "static shrink-0 self-start",
      },
    },
    popover: { slots: { content: "ds-menu" } },
    tooltip: { slots: { content: "ds-menu h-auto ds-py-micro ds-px-related" } },
    table: { slots: { root: "ds-table" } },
    alert: {
      slots: { root: "forgia-alert" },
      compoundVariants: [
        ...(["success", "warning", "error", "info"] as const).map((color) => ({
          color,
          class: { root: `ds-status-${color === "error" ? "danger" : color}` },
        })),
      ],
    },
    card: {
      slots: {
        root: "ds-card",
      },
      variants: { variant: { outline: { root: "bg-[var(--forgia-panel)]" } } },
    },
  },
});
