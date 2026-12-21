<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { aiOptions, aiKey } from "~/queries/ai";
import {
  aiLabels,
  aiLoginStateSchema,
  subscriptionLabels,
  type AiConnection,
  type AiLoginState,
  type ApiKeyProvider,
  type SubscriptionProvider,
} from "#shared/schemas/ai";

const { tx } = useAppLocale(),
  request = useOrganizationFetch(),
  scope = useOrganizationScope();
const { $queryClient } = useNuxtApp(),
  action = useAction(),
  notice = useAppNotification();
// A cancelled OAuth request can still settle after another dialog opens.
const oauth = shallowRef(useAction());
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
async function apply(raw: unknown, current: number) {
  const state = aiLoginStateSchema.parse(raw);
  login.value = state;
  if (state.state === "complete") {
    const provider = connecting.value;
    login.value = null;
    connecting.value = null;
    openAiMode.value = false;
    keyProvider.value = null;
    await invalidate();
    if (current !== generation) return;
    const row = query.data.value?.items.find(
      (item) => item.provider === provider,
    );
    if (row) configure(row);
    notice.show({ title: tx("Account AI collegato."), color: "success" });
  } else if (state.state === "pending") schedule();
}
async function start(provider: SubscriptionProvider, keepOpenAi = false) {
  cancel();
  if (!keepOpenAi) openAiMode.value = false;
  keyProvider.value = null;
  connecting.value = provider;
  const current = ++generation;
  await oauth.value.run(async () => {
    const result = await request("/api/ai", {
      method: "POST",
      body: { action: "start", provider },
      retry: 0,
    });
    if (current === generation) await apply(result, current);
    else await revoke(aiLoginStateSchema.parse(result).id);
  });
}
async function poll() {
  if (!login.value && connecting.value)
    return start(connecting.value, openAiMode.value);
  if (!login.value || login.value.state !== "pending") return;
  const id = login.value.id,
    current = generation;
  await oauth.value.run(async () => {
    const result = await request("/api/ai", {
      method: "POST",
      body: { action: "poll", id },
      retry: 0,
    });
    if (current === generation) await apply(result, current);
  });
}
async function answer() {
  if (!login.value?.prompt) return;
  clearTimeout(timer);
  const { id, prompt } = login.value,
    current = generation;
  await oauth.value.run(async () => {
    const result = await request("/api/ai", {
      method: "POST",
      body: { action: "answer", id, step: prompt.id, answer: response.value },
      retry: 0,
    });
    if (current !== generation) return;
    response.value = "";
    await apply(result, current);
  });
}
function cancel() {
  generation++;
  oauth.value = useAction();
  clearTimeout(timer);
  const id = login.value?.id;
  login.value = null;
  connecting.value = null;
  response.value = "";
  if (id) void revoke(id);
}
async function revoke(id: string) {
  await request("/api/ai", {
    method: "POST",
    body: { action: "cancel", id },
    retry: 0,
  }).catch(() => {});
}
onBeforeUnmount(() => {
  cancel();
});
const openAiMode = ref(false);
const openAiTab = ref<"oauth" | "key">("oauth");
const keyProvider = ref<ApiKeyProvider | null>(null);
const keyForm = reactive({
  apiKey: "",
  baseUrl: "",
});
const isKeyMode = computed(() => keyProvider.value !== null);
const connectOpen = computed(
  () =>
    openAiMode.value || !!login.value || isKeyMode.value || !!connecting.value,
);
const connectedRow = ref<AiConnection | null>(null);
function closeConnectModal() {
  openAiMode.value = false;
  keyProvider.value = null;
  connectedRow.value = null;
  keyForm.apiKey = "";
  action.error.value = "";
  cancel();
}
function openOpenAi() {
  openAiMode.value = true;
  openAiTab.value = "oauth";
  keyProvider.value = null;
  connectedRow.value = null;
  keyForm.apiKey = "";
  keyForm.baseUrl = "";
  action.error.value = "";
  void start("openai-codex", true);
}
function switchOpenAiTab(tab: "oauth" | "key") {
  if (openAiTab.value === tab) return;
  if (action.busy.value) return;
  keyForm.apiKey = "";
  openAiTab.value = tab;
  connectedRow.value = null;
  action.error.value = "";
  if (tab === "key") {
    cancel();
    keyProvider.value = "openai";
  } else {
    keyProvider.value = null;
    void start("openai-codex", true);
  }
}
function openKey(provider: ApiKeyProvider) {
  cancel();
  openAiMode.value = false;
  keyProvider.value = provider;
  connectedRow.value = null;
  keyForm.apiKey = "";
  keyForm.baseUrl =
    provider === "openai-compatible" ? "http://localhost:11434/v1" : "";
  action.error.value = "";
}
async function saveKey() {
  if (!keyProvider.value) return;
  const provider = keyProvider.value;
  await action.run(async () => {
    await request("/api/ai", {
      method: "POST",
      body: {
        action: "connectKey",
        provider,
        apiKey: keyForm.apiKey,
        ...(provider === "openai-compatible"
          ? { baseUrl: keyForm.baseUrl }
          : {}),
      },
      retry: 0,
    });
    keyForm.apiKey = "";
    await invalidate();
    const row = query.data.value?.items.find(
      (item) => item.provider === provider,
    );
    if (row) {
      connectedRow.value = row;
      form.model = row.model;
      form.isDefault =
        row.isDefault ||
        !query.data.value?.items.some((item) => item.isDefault);
    } else {
      closeConnectModal();
    }
    notice.show({ title: tx("Provider AI collegato."), color: "success" });
  });
}
async function saveInlineModel() {
  if (!connectedRow.value) return;
  const row = connectedRow.value;
  await action.run(async () => {
    await request("/api/ai", {
      method: "POST",
      body: {
        action: "configure",
        provider: row.provider,
        instanceId: row.instanceId,
        revision: row.revision,
        ...form,
      },
      retry: 0,
    });
    closeConnectModal();
    await invalidate();
    notice.show({ title: tx("Modello AI salvato."), color: "success" });
  });
}
async function save() {
  if (!target.value) return;
  const row = target.value;
  await action.run(async () => {
    await request("/api/ai", {
      method: "POST",
      body: {
        action: "configure",
        provider: row.provider,
        instanceId: row.instanceId,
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
        instanceId: row.instanceId,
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
  openKey,
  openOpenAi,
  configure,
  remove: (row: AiConnection) => {
    removing.value = row;
  },
  busy: action.busy,
});
</script>
<template>
  <AppNotice color="error" :description="action.error.value" />
  <AppModal
    size="sm"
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
            v-if="target?.models.length"
            v-model="form.model"
            :items="target.models"
            value-key="id"
            label-key="name"
            class="w-full" />
          <AppInput
            v-else
            v-model="form.model"
            placeholder="llama3.2"
            class="w-full"
        /></UFormField>
        <UCheckbox
          v-model="form.isDefault"
          :label="tx('Modello predefinito')"
        />
        <AppNotice color="error" :description="action.error.value" />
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
        'Rimuovi solo il tuo collegamento in questa organizzazione. Le interviste restano salvate; per continuare dovrai ricollegare l’account.',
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
  <AppModal
    :open="connectOpen"
    :title="
      openAiMode
        ? tx('GPT / OpenAI')
        : keyProvider
          ? aiLabels[keyProvider]
          : tx('Collega {value0}', { value0: serviceName })
    "
    :busy="isKeyMode && action.busy.value"
    @update:open="
      (value) => {
        if (!value) closeConnectModal();
      }
    "
  >
    <template #body>
      <div class="flex min-w-0 flex-col ds-gap-section">
        <UTabs
          v-if="openAiMode"
          :model-value="openAiTab"
          :items="[
            { label: tx('ChatGPT (OAuth)'), value: 'oauth' },
            { label: tx('OpenAI (API Key)'), value: 'key' },
          ]"
          :content="false"
          class="w-full ds-tabs-equal"
          @update:model-value="
            (value) => switchOpenAiTab(value as 'oauth' | 'key')
          "
        />
        <form
          v-if="isKeyMode"
          class="ds-stack-field"
          @submit.prevent="connectedRow ? saveInlineModel() : saveKey()"
        >
          <AppNotice color="error" :description="action.error.value" />
          <UFormField
            v-if="keyProvider === 'openai-compatible'"
            :label="tx('URL base')"
            required
          >
            <AppInput
              v-model="keyForm.baseUrl"
              placeholder="http://localhost:11434/v1"
              :disabled="!!connectedRow"
              class="w-full"
            />
          </UFormField>
          <UFormField
            :label="
              keyProvider === 'openai-compatible'
                ? tx('Chiave API (opzionale)')
                : tx('Chiave API')
            "
            :required="keyProvider !== 'openai-compatible'"
          >
            <AppInput
              v-model="keyForm.apiKey"
              type="password"
              :disabled="!!connectedRow"
              class="w-full"
            />
          </UFormField>
          <template v-if="connectedRow">
            <div class="ds-divider-top ds-border ds-pt-field ds-stack-field">
              <UFormField :label="tx('Modello')" required>
                <AppSelectMenu
                  v-if="connectedRow.models.length"
                  v-model="form.model"
                  :items="connectedRow.models"
                  value-key="id"
                  label-key="name"
                  class="w-full"
                />
                <AppInput
                  v-else
                  v-model="form.model"
                  placeholder="llama3.2"
                  class="w-full"
                />
              </UFormField>
              <UCheckbox
                v-model="form.isDefault"
                :label="tx('Modello predefinito')"
              />
            </div>
            <AppFormActions>
              <UButton
                color="neutral"
                variant="outline"
                :disabled="action.busy.value"
                @click="closeConnectModal()"
                >{{ tx("Annulla") }}</UButton
              >
              <UButton
                type="submit"
                :disabled="!form.model"
                :loading="action.busy.value"
                >{{ tx("Salva") }}</UButton
              >
            </AppFormActions>
          </template>
          <AppFormActions v-else>
            <UButton
              color="neutral"
              variant="outline"
              :disabled="action.busy.value"
              @click="closeConnectModal()"
              >{{ tx("Annulla") }}</UButton
            >
            <UButton type="submit" :loading="action.busy.value">{{
              tx("Continua")
            }}</UButton>
          </AppFormActions>
        </form>
        <div v-if="!isKeyMode" class="ds-stack-section">
          <AppNotice color="error" :description="oauth.error.value" />
          <p v-if="login?.state === 'failed'">
            {{
              tx("Accesso AI non riuscito. Chiudi e riprova il collegamento.")
            }}
          </p>
          <div v-if="login?.state !== 'failed'" class="ds-stack-section">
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
                <p
                  v-if="copied"
                  role="status"
                  class="ds-type-body ds-text-muted"
                >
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
                <AppSelectMenu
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
                  :loading="oauth.busy.value"
                  >{{ tx("Continua") }}</UButton
                ></AppFormActions
              >
            </form>

            <div
              v-if="!login?.prompt && !oauth.error.value"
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
              v-if="oauth.error.value"
              color="neutral"
              variant="outline"
              @click="poll"
              >{{ tx("Riprova") }}</UButton
            >
          </div>
        </div>
      </div>
    </template>
    <template #footer
      ><div v-show="!isKeyMode" class="flex w-full justify-end">
        <UButton color="neutral" variant="outline" @click="closeConnectModal">{{
          tx("Annulla")
        }}</UButton>
      </div></template
    >
  </AppModal>
</template>
