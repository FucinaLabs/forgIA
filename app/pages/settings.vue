<script setup lang="ts">
const { tx } = useAppLocale();
const hash = useHydratedHash();
const title = computed(() =>
  hash.value === "#invitations"
    ? tx("Inviti")
    : hash.value === "#ai-exclusions"
      ? tx("Esclusioni AI")
      : hash.value === "#knowledge"
        ? tx("Knowledge")
        : tx("Profilo"),
);
useHead({
  get title() {
    return `${title.value} · ForgIA`;
  },
});
const { identity } = useIdentity();
const { data, error, isPending, isFetching, refetch } = useAdminOverview();
const knowledgeList = ref<{ openCreate: () => void } | null>(null);
</script>

<template>
  <section>
    <AppPageHeading :title="title">
      <UButton
        v-if="data && identity?.user?.isAdmin && hash === '#knowledge'"
        icon="i-lucide-plus"
        @click="knowledgeList?.openCreate()"
      >
        {{ tx("Aggiungi documento") }}
      </UButton>
    </AppPageHeading>
    <div class="w-full min-w-0" :aria-busy="isFetching">
      <AppNotice
        v-if="error"
        :trigger="error"
        color="error"
        variant="soft"
        :title="tx('Impossibile aggiornare le impostazioni.')"
        :description="
          tx('Puoi riprovare senza ripetere le modifiche già salvate.')
        "
        class="ds-mb-section"
        :actions="[
          {
            get label() {
              return tx('Riprova caricamento');
            },
            color: 'error',
            variant: 'outline',
            onClick: () => refetch(),
          },
        ]"
      />
      <p
        v-if="isPending && !data"
        role="status"
        class="ds-type-body ds-text-muted"
      >
        {{ tx("Caricamento delle impostazioni…") }}
      </p>
      <template v-if="data && identity?.user?.isAdmin">
        <AdminSettingsForm
          v-show="
            hash !== '#invitations' &&
            hash !== '#ai-exclusions' &&
            hash !== '#knowledge'
          "
          :settings="data.settings"
          section="general"
        />
        <RepositoriesExclusionsForm
          v-show="hash === '#ai-exclusions'"
          endpoint="/api/admin/ai-exclusions"
          organization
        />
        <ProjectsKnowledge
          ref="knowledgeList"
          v-show="hash === '#knowledge'"
          organization
        />
        <div
          v-show="hash === '#invitations'"
          class="flex min-w-0 flex-col ds-gap-section"
        >
          <AdminSettingsForm :settings="data.settings" section="invitations" />
          <AdminSmtpForm />
        </div>
      </template>
    </div>
  </section>
</template>
