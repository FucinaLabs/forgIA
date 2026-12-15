import { version, dependencies } from "./package.json";
import runtimePackage from "./runtime/package.json";
export default defineNuxtConfig({
  runtimeConfig: {
    public: {
      version,
      piVersion: runtimePackage.dependencies["@earendil-works/pi-coding-agent"],
      nuxtVersion: dependencies.nuxt,
      nodeVersion: "",
      brandEmber: process.env.FORGIA_BRAND_EMBER || "#e64819",
      diagnosticsEnabled: process.env.FORGIA_DIAGNOSTICS_ENABLED !== "false",
    },
  },
  compatibilityDate: "2026-11-24",
  devtools: { enabled: true },
  telemetry: false,
  modules: ["@nuxt/ui"],
  ui: { fonts: false },
  colorMode: {
    preference: "system",
    fallback: "dark",
    classSuffix: "",
    storage: "cookie",
    storageKey: "forgia-color-mode",
  },
  icon: {
    mode: "svg",
    provider: "none",
    fallbackToApi: false,
    clientBundle: {
      scan: true,
      icons: [
        "lucide:house",
        "lucide:users",
        "lucide:shield-check",
        "lucide:log-out",
        "lucide:arrow-right",
        "lucide:mail",
        "lucide:check",
        "lucide:circle-check",
        "lucide:circle-dot",
        "lucide:key-round",
        "lucide:sun",
        "lucide:moon",
        "lucide:circle-alert",
        "lucide:loader-circle",
        "lucide:panel-left-open",
        "lucide:panel-left-close",
        "lucide:circle-question-mark",
        "lucide:paperclip",
        "lucide:image",
        "lucide:file-text",
        "lucide:link",
        "lucide:bold",
        "lucide:italic",
        "lucide:heading-2",
        "lucide:list",
        "lucide:code",
        "lucide:quote",
        "lucide:maximize-2",
        "lucide:minimize-2",
        "lucide:message-square-text",
        "lucide:eye",
        "lucide:pencil",
        "lucide:upload",
      ],
    },
  },
  css: ["~/assets/main.css"],
  nitro: {
    preset: "node-server",
    experimental: { asyncContext: true },
    serverAssets: [
      { baseName: "migrations", dir: "./server/database/migrations" },
    ],
  },
  typescript: {
    strict: true,
    tsConfig: {
      compilerOptions: {
        noUnusedLocals: true,
        noUnusedParameters: true,
      },
    },
  },
  app: {
    head: {
      title: "ForgIA",
      htmlAttrs: { lang: "it" },
      link: [{ rel: "icon", type: "image/svg+xml", href: "/favicon.svg" }],
      meta: [
        {
          name: "description",
          content:
            "Interviste collaborative, requisiti e sviluppo software con AI.",
        },
      ],
    },
  },
});
