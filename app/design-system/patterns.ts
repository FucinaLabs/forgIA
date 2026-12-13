/** Public, closed Nuxt UI adapter variants. Feature-local :ui objects are forbidden. */
const settingsDialog = {
  content: "ds-dialog-settings",
  header: "ds-settings-header",
  body: "ds-settings-body",
  footer: "ds-settings-footer",
} as const;
const dialogSizes = {
  xs: { content: "ds-dialog-xs" },
  sm: { content: "ds-dialog-sm" },
  md: { content: "ds-dialog" },
  lg: { content: "ds-dialog-lg" },
  xl: { content: "ds-dialog-xl" },
} as const;
const confirmDialog = {
  content: "ds-dialog-narrow",
  header: "ds-confirm-header ds-divider-bottom ds-border",
  footer: "ds-dialog-footer ds-confirm-footer ds-divider-top ds-border",
} as const;

export const designUi = {
  settingsDialog,
  settingsTabs: {
    root: "ds-settings-tabs",
    list: "ds-settings-nav",
    trigger: "ds-settings-trigger",
    content: "ds-settings-content",
  },
  dialogSizes,
  modal: {
    ...dialogSizes,
    fullscreen: { content: "ds-dialog-fullscreen" },
    confirm: confirmDialog,
    settings: settingsDialog,
  },
  dialogWide: { content: "ds-dialog-wide" },
  dialogMedium: { content: "ds-dialog" },
  slideoverWide: { content: "ds-slideover-wide" },
  confirm: confirmDialog,
  tabs: { list: "w-full", trigger: "min-w-0 flex-1" },
  menu: { content: "ds-w-menu" },
  accountMenu: {
    content: "ds-w-picker ds-viewport-width",
    item: "ds-menu-item items-center",
    itemLabel: "whitespace-normal break-words",
  },
  wrappedLabel: { label: "whitespace-normal break-words text-left" },
  otp: { base: "ds-font-mono ds-tracking-widest" },
  table: {
    caption: "sr-only",
    th: "ds-min-w-cell align-middle",
    td: "ds-min-w-cell ds-max-w-search align-middle whitespace-normal break-words",
  },
  tableFixed: {
    caption: "sr-only",
    base: "w-full ds-table-min table-fixed",
    th: "ds-min-w-cell align-middle",
    td: "ds-min-w-cell ds-max-w-search align-middle whitespace-normal break-words",
  },
} as const;
