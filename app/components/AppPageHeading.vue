<script setup lang="ts">
defineProps<{ title: string; description?: string }>();

const actionsEl = useTemplateRef<HTMLElement>("actionsEl");
const hasAction = ref(false);

function findPrimaryButton(): HTMLButtonElement | null {
  return (
    actionsEl.value?.querySelector<HTMLButtonElement>(
      'button:not(:disabled):not([aria-disabled="true"])',
    ) ?? null
  );
}

const { visible: shortcutsVisible } = useAltShortcuts({
  onKey: {
    KeyN: () => {
      findPrimaryButton()?.click();
    },
  },
});

watch(shortcutsVisible, (open) => {
  hasAction.value = open ? Boolean(findPrimaryButton()) : false;
});
</script>

<template>
  <header
    class="ds-page-heading flex flex-wrap items-center justify-between ds-gap-field"
  >
    <div class="min-w-0 ds-width-form">
      <h1 class="ds-page-title break-words ds-text-primary">
        {{ title }}
      </h1>
      <p
        v-if="description"
        class="ds-mt-compact ds-type-body ds-text-muted sm:ds-type-component"
      >
        {{ description }}
      </p>
    </div>
    <div
      id="section-actions"
      ref="actionsEl"
      class="ml-auto flex flex-wrap items-center justify-end ds-gap-related"
    >
      <slot />
      <AppShortcutBadge
        label="N"
        :visible="shortcutsVisible && hasAction"
        modifier
      />
    </div>
  </header>
</template>
