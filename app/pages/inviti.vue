<script setup lang="ts">
const { tx } = useAppLocale();
useHead({
  get title() {
    return tx("Inviti · ForgIA");
  },
});
const inviting = ref(false);
const inviteBusy = ref(false);
const { data, error, isPending, refetch } = useInvitationSettings();
</script>

<template>
  <section>
    <AppPageHeading :title="tx('Inviti')"
      ><UButton
        v-if="data"
        icon="i-lucide-user-plus"
        @click="inviting = true"
        >{{ tx("Invita") }}</UButton
      ></AppPageHeading
    >
    <div class="max-w-xl">
      <AppNotice
        v-if="error"
        :trigger="error"
        :title="tx('Impossibile caricare le impostazioni degli inviti.')"
        color="error"
        class="ds-mb-section"
        :actions="[
          {
            get label() {
              return tx('Riprova');
            },
            onClick: () => refetch(),
          },
        ]"
      />
      <p v-if="isPending" role="status" class="ds-type-body ds-text-muted">
        {{ tx("Caricamento…") }}
      </p>
      <AppModal v-model:open="inviting" :title="tx('Invita')" :busy="inviteBusy"
        ><template #body
          ><AdminInviteForm
            @busy="inviteBusy = $event"
            v-if="inviting && data"
            :settings="data" /></template
      ></AppModal>
    </div>
  </section>
</template>
