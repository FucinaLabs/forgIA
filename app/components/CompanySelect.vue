<script setup lang="ts">
const { designUi } = useDesignSystem();
const { tx } = useAppLocale();
const { identity } = useIdentity();
const { change: switchCompany, busy } = useCompanySwitch();
const open = ref(false);
const creating = ref(false);
const block = useTemplateRef<HTMLDivElement>("block");
const switcher = useTemplateRef<{ focus: () => void }>("switcher");
const company = computed(() =>
  identity.value?.companies?.find(
    (item) => item.id === identity.value?.companyId,
  ),
);
async function change(id: string) {
  open.value = false;
  await switchCompany(id);
}
</script>
<template>
  <div
    ref="block"
    class="flex ds-min-h-control min-w-0 items-center ds-gap-micro"
  >
    <AppResourceLogo
      v-if="company?.hasPhoto"
      kind="companies"
      :id="company.id"
      :name="company.name"
      :has-photo="true"
      :revision="company.revision || 0"
      size="xs"
      class="ds-mr-micro"
    />
    <NuxtLink
      to="/"
      :title="company?.name"
      class="ds-link ds-max-w-label truncate ds-type-body ds-font-medium xl:ds-max-w-picker"
      >{{ company?.name }}</NuxtLink
    >
    <AppContextSwitcher
      ref="switcher"
      v-model:open="open"
      :reference="block || undefined"
      :label="tx('Cambia azienda')"
      :disabled="busy"
    >
      <div
        class="flex ds-max-h-popover ds-w-picker ds-viewport-width flex-col ds-gap-micro overflow-y-auto ds-p-related"
      >
        <UButton
          v-if="identity?.user?.isInstallationAdmin"
          icon="i-lucide-plus"
          color="primary"
          variant="soft"
          class="justify-start"
          @click="
            open = false;
            creating = true;
          "
          >{{ tx("Crea azienda") }}</UButton
        >
        <UButton
          v-for="item in identity?.companies"
          :key="item.id"
          :label="item.name"
          :trailing-icon="
            item.id === identity?.companyId ? 'i-lucide-check' : undefined
          "
          :disabled="busy"
          color="neutral"
          variant="ghost"
          class="ds-min-h-control justify-between"
          :ui="designUi.wrappedLabel"
          @click="change(item.id)"
        />
      </div>
    </AppContextSwitcher>
    <CompaniesCreateDialog
      v-if="creating"
      v-model:open="creating"
      :return-focus="() => switcher?.focus()"
    />
  </div>
</template>
