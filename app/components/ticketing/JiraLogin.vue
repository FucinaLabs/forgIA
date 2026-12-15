<script setup lang="ts">
const props = defineProps<{ systemId: string }>();
const open = defineModel<boolean>("open", { default: false });
const { tx } = useAppLocale(),
  request = useOrganizationFetch(),
  scope = useOrganizationScope();
const { $queryClient } = useNuxtApp();
const action = useAction(),
  notice = useAppNotification();
const login = shallowRef<{ id: string; url: string } | null>(null);
let timer: ReturnType<typeof setTimeout> | undefined;
let generation = 0;
async function cancel() {
  generation++;
  clearTimeout(timer);
  const previous = login.value;
  login.value = null;
  if (previous)
    await request(`/api/ticketing/systems/${props.systemId}`, {
      method: "POST",
      body: { action: "jira-cancel", id: previous.id },
      retry: 0,
    }).catch(() => {});
}
async function poll() {
  const current = generation,
    id = login.value?.id;
  if (!id || !open.value) return;
  await action.run(async () => {
    const result = await request<{ state: string }>(
      `/api/ticketing/systems/${props.systemId}`,
      { method: "POST", body: { action: "jira-status", id }, retry: 0 },
    );
    if (current !== generation) return;
    if (result.state === "connected") {
      await $queryClient.invalidateQueries({ queryKey: ["ticketing", scope] });
      notice.show({ title: tx("Account Jira collegato."), color: "success" });
      open.value = false;
    } else if (["failed", "expired", "cancelled"].includes(result.state)) {
      login.value = null;
      action.error.value = tx(
        "Accesso Jira non completato. Verifica il sito autorizzato e riprova.",
      );
    } else
      timer = setTimeout(() => {
        void poll();
      }, 3000);
  });
}
async function start() {
  await cancel();
  const current = generation;
  await action.run(async () => {
    const result = await request<{ id: string; url: string }>(
      `/api/ticketing/systems/${props.systemId}`,
      { method: "POST", body: { action: "jira-login" }, retry: 0 },
    );
    if (current !== generation || !open.value) {
      await request(`/api/ticketing/systems/${props.systemId}`, {
        method: "POST",
        body: { action: "jira-cancel", id: result.id },
        retry: 0,
      }).catch(() => {});
      return;
    }
    login.value = result;
    timer = setTimeout(() => {
      void poll();
    }, 3000);
  });
}
watch(
  open,
  (value) => {
    if (value) void start();
    else void cancel();
  },
  { immediate: true },
);
onBeforeUnmount(() => {
  void cancel();
});
</script>
<template>
  <AppModal v-model:open="open" size="sm" :title="tx('Collega account Jira')">
    <template #body>
      <div class="ds-stack-field">
        <p class="ds-type-body ds-text-muted">
          {{
            tx(
              "Autorizza il tuo account Atlassian per il sito Jira configurato. Questa finestra si aggiorna automaticamente.",
            )
          }}
        </p>
        <UButton
          v-if="login"
          :to="login.url"
          target="_blank"
          rel="noopener noreferrer"
          icon="i-lucide-external-link"
          >{{ tx("Apri Atlassian") }}</UButton
        >
        <p v-if="login" role="status" class="ds-type-body ds-text-muted">
          {{ tx("In attesa dell’autorizzazione…") }}
        </p>
        <AppNotice color="error" :description="action.error.value" />
        <TicketingJiraGuide />
        <AppFormActions>
          <UButton color="neutral" variant="outline" @click="open = false">{{
            tx("Annulla")
          }}</UButton>
          <UButton v-if="!login" :loading="action.busy.value" @click="start">{{
            tx("Riprova")
          }}</UButton>
        </AppFormActions>
      </div>
    </template>
  </AppModal>
</template>
