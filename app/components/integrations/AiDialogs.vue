<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { aiOptions, aiKey } from "~/queries/ai";
import {
  aiLoginStateSchema,
  subscriptionLabels,
  type AiConnection,
  type AiLoginState,
  type SubscriptionProvider,
} from "#shared/schemas/ai";

const { tx } = useAppLocale(),
  request = useCompanyFetch(),
  scope = useCompanyScope();
const { $queryClient } = useNuxtApp(),
  action = useAction(),
  notice = useAppNotification();
const query = useQuery(aiOptions(request, scope));
const connecting = ref<SubscriptionProvider | null>(null);
const login = shallowRef<AiLoginState | null>(null),
  response = ref("");
const target = ref<AiConnection | null>(null),
  removing = ref<AiConnection | null>(null);
const copied = ref(false),
  copying = ref(false),
  copyError = ref(false);
const serviceName = computed(() =>
  connecting.value ? subscriptionLabels[connecting.value] : tx("Servizio AI"),
);
watch(
  () => login.value?.code,
  () => {
    copied.value = false;
    copyError.value = false;
  },
);
async function copyCode() {
  const code = login.value?.code;
  if (!code) return;
  copied.value = false;
  copying.value = true;
  copyError.value = false;
  try {
    await navigator.clipboard.writeText(code);
    if (login.value?.code === code) copied.value = true;
  } catch {
    if (login.value?.code === code) copyError.value = true;
  } finally {
    copying.value = false;
  }
}
const form = reactive({ model: "", isDefault: false });
let timer: ReturnType<typeof setTimeout> | undefined;
let generation = 0;
async function invalidate() {
  await $queryClient.invalidateQueries({ queryKey: aiKey(scope) });
}
function configure(row: AiConnection) {
  target.value = row;
  form.model = row.model;
  form.isDefault =
    row.isDefault || !query.data.value?.items.some((item) => item.isDefault);
}
function schedule() {
  clearTimeout(timer);
  timer = setTimeout(() => {
    void poll();
  }, 2000);
}
async function apply(raw: unknown) {
  const state = aiLoginStateSchema.parse(raw);
  login.value = state;
  if (state.state === "complete") {
    login.value = null;
    await invalidate();
    const row = query.data.value?.items.find(
      (item) => item.provider === connecting.value,
    );
    if (row) configure(row);
    notice.show({ title: tx("Account AI collegato."), color: "success" });
  } else if (state.state === "pending") schedule();
}
async function start(provider: SubscriptionProvider) {
  await cancel();
  connecting.value = provider;
  const current = ++generation;
  await action.run(async () => {
    const result = await request("/api/ai", {
      method: "POST",
      body: { action: "start", provider },
      retry: 0,
    });
    if (current === generation) await apply(result);
  });
}
async function poll() {
  if (!login.value || login.value.state !== "pending") return;
  const id = login.value.id,
    current = generation;
  await action.run(async () => {
    const result = await request("/api/ai", {
      method: "POST",
      body: { action: "poll", id },
      retry: 0,
    });
    if (current === generation) await apply(result);
  });
}
async function answer() {
  if (!login.value?.prompt) return;
  clearTimeout(timer);
  const { id, prompt } = login.value,
    current = generation;
  await action.run(async () => {
    const result = await request("/api/ai", {
      method: "POST",
      body: { action: "answer", id, step: prompt.id, answer: response.value },
      retry: 0,
    });
    response.value = "";
    if (current === generation) await apply(result);
  });
}
async function cancel() {
  generation++;
  clearTimeout(timer);
  const id = login.value?.id;
  login.value = null;
  response.value = "";
  if (id)
    await request("/api/ai", {
      method: "POST",
      body: { action: "cancel", id },
      retry: 0,
    }).catch(() => {});
}
onBeforeUnmount(() => {
  void cancel();
});
async function save() {
  if (!target.value) return;
  const row = target.value;
  await action.run(async () => {
    await request("/api/ai", {
      method: "POST",
      body: {
        action: "configure",
        provider: row.provider,
        revision: row.revision,
        ...form,
      },
      retry: 0,
    });
    target.value = null;
    await invalidate();
    notice.show({ title: tx("Modello AI salvato."), color: "success" });
  });
}
async function disconnect() {
  if (!removing.value) return;
  const row = removing.value;
  await action.run(async () => {
    await request("/api/ai", {
      method: "POST",
      body: {
        action: "disconnect",
        provider: row.provider,
        revision: row.revision,
      },
      retry: 0,
    });
    removing.value = null;
    await invalidate();
    notice.show({ title: tx("Collegamento rimosso."), color: "success" });
  });
}
defineExpose({
  start,
  configure,
  remove: (row: AiConnection) => {
    removing.value = row;
  },
  busy: action.busy,
});
</script>
<template>
  <FormAlert :message="action.error.value" />
  <AppModal
    :open="!!login"
    :title="tx('Collega {value0}', { value0: serviceName })"
    @update:open="
      (value) => {
        if (!value) void cancel();
      }
    "
  >
    <template #body>
      <AppStack gap="section">
        <FormAlert :message="action.error.value" />
        <p v-if="login?.state === 'failed'">
          {{ tx("Accesso AI non riuscito. Chiudi e riprova il collegamento.") }}
        </p>
        <template v-else>
          <p class="ds-type-body ds-text-muted">
            {{
              tx(
                "Completa l’accesso a {value0} per usare i modelli in ForgIA.",
                { value0: serviceName },
              )
            }}
          </p>
          <ol
            v-if="login?.url || login?.code"
            class="list-decimal ds-stack-section ds-pl-section marker:ds-font-semibold"
          >
            <li v-if="login?.code" class="ds-stack-related ds-pl-related">
              <p class="ds-font-medium">
                {{ tx("Copia il codice di accesso") }}
              </p>
              <div
                class="flex flex-wrap items-center justify-between ds-gap-field ds-radius-container ds-outline ds-border ds-bg-elevated ds-p-field"
              >
                <code
                  class="min-w-0 ds-font-mono ds-type-metric ds-tracking-wide break-all select-all sm:ds-type-title"
                  :aria-label="tx('Codice di accesso')"
                  >{{ login.code }}</code
                >
                <UButton
                  color="neutral"
                  variant="outline"
                  :icon="copied ? 'i-lucide-check' : 'i-lucide-copy'"
                  :aria-label="tx('Copia codice di accesso')"
                  :loading="copying"
                  @click="copyCode"
                  >{{ copied ? tx("Copiato") : tx("Copia") }}</UButton
                >
              </div>
              <p v-if="copied" role="status" class="ds-type-body ds-text-muted">
                {{ tx("Codice copiato.") }}
              </p>
              <p
                v-if="copyError"
                role="alert"
                class="ds-type-body ds-text-muted"
              >
                {{ tx("Seleziona il codice e copialo manualmente.") }}
              </p>
            </li>
            <li v-if="login?.url" class="ds-stack-related ds-pl-related">
              <p class="ds-font-medium">{{ tx("Autorizza l’accesso") }}</p>
              <p v-if="login.code" class="ds-type-body ds-text-muted">
                {{
                  tx(
                    "Incolla il codice nella pagina di {value0} e conferma l’accesso.",
                    { value0: serviceName },
                  )
                }}
              </p>
              <p v-else-if="login.message" class="ds-type-body ds-text-muted">
                {{ login.message }}
              </p>
              <UButton
                :to="login.url"
                target="_blank"
                rel="noopener noreferrer"
                trailing-icon="i-lucide-external-link"
                >{{ tx("Apri {value0}", { value0: serviceName }) }}</UButton
              >
              <p class="ds-type-body ds-text-muted">
                {{ tx("La pagina si apre in una nuova scheda.") }}
              </p>
            </li>
          </ol>
          <form
            v-if="login?.prompt"
            class="ds-stack-field"
            @submit.prevent="answer"
          >
            <UFormField
              :label="login.prompt.message"
              :required="login.prompt.type !== 'text'"
            >
              <AppSelect
                v-if="login.prompt.options"
                v-model="response"
                :items="login.prompt.options"
                value-key="id"
                label-key="label"
                class="w-full"
              />
              <AppInput
                v-else
                v-model="response"
                :type="login.prompt.type === 'secret' ? 'password' : 'text'"
                autocomplete="off"
                :maxlength="8192"
                class="w-full"
              />
            </UFormField>
            <AppFormActions
              ><UButton
                type="submit"
                :disabled="login.prompt.type === 'manual_code' && !response"
                :loading="action.busy.value"
                >{{ tx("Continua") }}</UButton
              ></AppFormActions
            >
          </form>

          <div
            v-if="!login?.prompt && !action.error.value"
            role="status"
            class="flex items-start ds-gap-related ds-divider-top ds-border ds-pt-field ds-type-body ds-text-muted"
          >
            <UIcon
              name="i-lucide-loader-circle"
              class="ds-mt-micro ds-size-icon shrink-0 motion-safe:animate-spin"
              aria-hidden="true"
            />
            <div class="ds-stack-related">
              <p class="ds-font-medium ds-text-primary">
                {{
                  login?.url
                    ? tx("In attesa di autorizzazione…")
                    : tx("Preparazione dell’accesso…")
                }}
              </p>
              <p>{{ tx("Questa finestra si aggiorna automaticamente.") }}</p>
            </div>
          </div>
          <UButton
            v-if="action.error.value"
            color="neutral"
            variant="outline"
            @click="poll"
            >{{ tx("Riprova") }}</UButton
          >
        </template>
      </AppStack>
    </template>
    <template #footer
      ><div class="flex w-full justify-end">
        <UButton color="neutral" variant="outline" @click="cancel">{{
          tx("Annulla")
        }}</UButton>
      </div></template
    >
  </AppModal>
  <AppModal
    :open="!!target"
    :title="tx('Scegli modello')"
    :busy="action.busy.value"
    @update:open="
      (value) => {
        if (!value) target = null;
      }
    "
  >
    <template #body
      ><form class="ds-stack-field" @submit.prevent="save">
        <UFormField :label="tx('Modello')" required
          ><AppSelectMenu
            v-model="form.model"
            :items="target?.models || []"
            value-key="id"
            label-key="name"
            class="w-full"
        /></UFormField>
        <UCheckbox
          v-model="form.isDefault"
          :label="tx('Modello predefinito')"
        />
        <FormAlert :message="action.error.value" />
        <AppFormActions
          ><UButton
            type="submit"
            :disabled="!form.model"
            :loading="action.busy.value"
            >{{ tx("Salva") }}</UButton
          ></AppFormActions
        >
      </form></template
    >
  </AppModal>
  <AppConfirmModal
    :open="!!removing"
    :title="tx('Scollega account AI')"
    :body="
      tx(
        'Rimuovi solo il tuo collegamento in questa azienda. Le interviste restano salvate; per continuare dovrai ricollegare l’account.',
      )
    "
    :confirmation-text="tx('SCOLLEGA')"
    :confirm-label="tx('Scollega')"
    :cancel-label="tx('Annulla')"
    :busy="action.busy.value"
    :error="action.error.value"
    @update:open="!$event && (removing = null)"
    @confirm="disconnect"
  />
</template>
