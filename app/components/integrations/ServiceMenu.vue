<script setup lang="ts">
const { designUi } = useDesignSystem();
import {
  ticketingServices,
  type TicketingProviderId,
} from "#shared/ticketing/providers";
import {
  aiLabels,
  subscriptionLabels,
  type ApiKeyProvider,
  type SubscriptionProvider,
} from "#shared/schemas/ai";
const { tx } = useAppLocale();
const props = withDefaults(
  defineProps<{
    disabled?: boolean;
    label?: string;
    includeAi?: boolean;
    ticketing?: boolean;
    secondary?: boolean;
  }>(),
  {
    ticketing: true,
    label: "Aggiungi integrazione",
  },
);
const emit = defineEmits<{
  select: [provider: TicketingProviderId];
  ai: [provider: SubscriptionProvider];
  aiKey: [provider: ApiKeyProvider];
  aiOpenAi: [];
}>();
const items = computed(() => [
  ...(props.ticketing
    ? [
        { label: tx("Ticketing"), type: "label" as const },
        ...Object.entries(ticketingServices)
          .sort((a, b) => a[1].name.localeCompare(b[1].name))
          .map(([provider, service]) => ({
            label: service.name,
            slot: "service" as const,
            provider: provider as TicketingProviderId,
            onSelect: () => emit("select", provider as TicketingProviderId),
          })),
      ]
    : []),
  ...(props.includeAi
    ? [
        ...(props.ticketing ? [{ type: "separator" as const }] : []),
        { label: tx("AI"), type: "label" as const },
        ...Object.entries(subscriptionLabels)
          .filter(([provider]) => provider !== "openai-codex")
          .sort((a, b) => a[1].localeCompare(b[1]))
          .map(([provider, label]) => ({
            label,
            icon: "i-lucide-bot",
            onSelect: () => emit("ai", provider as SubscriptionProvider),
          })),
        {
          label: tx("GPT / OpenAI"),
          icon: "i-lucide-bot",
          onSelect: () => emit("aiOpenAi"),
        },
        ...(
          ["google", "opencode", "openai-compatible"] as ApiKeyProvider[]
        ).map((provider) => ({
          label: aiLabels[provider],
          icon:
            provider === "openai-compatible"
              ? "i-lucide-server"
              : "i-lucide-key-round",
          onSelect: () => emit("aiKey", provider),
        })),
      ]
    : []),
]);
</script>
<template>
  <UDropdownMenu :items="items" :content="{ align: 'end' }" :ui="designUi.menu"
    ><UButton
      icon="i-lucide-plus"
      :disabled="disabled"
      :color="secondary ? 'neutral' : 'primary'"
      :variant="secondary ? 'outline' : 'solid'"
      >{{ tx(label)
      }}<template #trailing>
        <span class="ds-menu-trigger-arrow"
          ><UIcon name="i-lucide-chevron-down"
        /></span> </template
    ></UButton>
    <template #service-leading="{ item }"
      ><TicketingProviderLogo :provider="item.provider"
    /></template>
  </UDropdownMenu>
</template>
