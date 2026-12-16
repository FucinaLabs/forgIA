<script setup lang="ts">
const { tx } = useAppLocale();
const hash = useHydratedHash();
const title = computed(() =>
  hash.value === "#inviti"
    ? tx("Inviti")
    : hash.value === "#esclusioni-ai"
      ? tx("Esclusioni AI")
      : tx("Generali"),
);
useHead({
  get title() {
    return `${title.value} · ForgIA`;
  },
});
const { identity } = useIdentity();
const { data, error, isPending, isFetching, refetch } = useAdminOverview();
</script>

<template>
  <section>
    <AppPageHeading :title="title" />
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
          v-show="hash !== '#inviti' && hash !== '#esclusioni-ai'"
          :settings="data.settings"
          section="general"
        />
        <RepositoriesExclusionsForm
          v-show="hash === '#esclusioni-ai'"
          endpoint="/api/admin/ai-exclusions"
          organization
        />
        <div
          v-show="hash === '#inviti'"
          class="flex min-w-0 flex-col ds-gap-section"
        >
          <AdminSettingsForm :settings="data.settings" section="invitations" />
          <AdminSmtpForm />
        </div>
      </template>
    </div>
  </section>
</template>
