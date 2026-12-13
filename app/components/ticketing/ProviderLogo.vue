<script setup lang="ts">
import {
  ticketingServices,
  type TicketingProviderId,
} from "#shared/ticketing/providers";
defineProps<{ provider: TicketingProviderId }>();
</script>
<template>
  <span
    v-if="provider === 'github'"
    aria-hidden="true"
    class="ds-provider-mask inline-block ds-size-icon-large shrink-0 ds-bg-current"
    :style="{
      maskImage: `url(${ticketingServices[provider].logo})`,
    }"
  />
  <img
    v-else
    :src="ticketingServices[provider].logo"
    alt=""
    class="ds-size-icon-large shrink-0 object-contain"
  />
</template>
