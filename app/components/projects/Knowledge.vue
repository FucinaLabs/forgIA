<script setup lang="ts">
import { useQuery, useQueryClient } from "@tanstack/vue-query";
import {
  knowledgeByteLength,
  knowledgeCategories,
  MAX_KNOWLEDGE_CONTENT_BYTES,
  projectKnowledgeInputSchema,
  organizationKnowledgeInputSchema,
  type KnowledgeItem,
  type KnowledgeList,
  type KnowledgeCategory,
} from "#shared/schemas/knowledge";
import type { ProjectRecord } from "#shared/types/projects";
import { formatActionError } from "~/utils/errors";

const props = defineProps<{
  project?: ProjectRecord;
  organization?: boolean;
}>();
const { tx, localizedSchema } = useAppLocale();
const request = useOrganizationFetch();
const scope = useOrganizationScope();
const queryClient = useQueryClient();
const notifications = useAppNotification();
const isOrganization = computed(() => props.organization === true);
const projectId = computed(() => props.project?.id ?? "");
const endpoint = computed(() =>
  isOrganization.value
    ? "/api/admin/knowledge"
    : `/api/projects/${projectId.value}/knowledge`,
);
const queryKey = computed(() =>
  isOrganization.value
    ? (["company", scope, "admin-knowledge"] as const)
    : ([
        "company",
        scope,
        "project-knowledge-manage",
        projectId.value,
      ] as const),
);
const { data, error, isPending, refetch } = useQuery({
  queryKey,
  enabled: computed(() => isOrganization.value || !!projectId.value),
  queryFn: ({ queryKey: key, signal }) =>
    request<KnowledgeList>(
      key[2] === "admin-knowledge"
        ? "/api/admin/knowledge"
        : `/api/projects/${key[3]}/knowledge`,
      { signal },
    ),
});
async function invalidate() {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKey.value }),
    queryClient.invalidateQueries({
      queryKey: isOrganization.value
        ? ["company", scope, "organization-knowledge"]
        : ["company", scope, "project-knowledge", projectId.value],
    }),
  ]);
}
const action = useAction();

const editorOpen = ref(false);
const editing = ref<KnowledgeItem | null>(null);
const previewing = ref<KnowledgeItem | null>(null);
const deleting = ref<KnowledgeItem | null>(null);
const editorTab = ref<"write" | "preview">("write");
const isFullscreen = ref(false);
const isDragging = ref(false);
const dragDepth = ref(0);
const importError = ref("");
const fileInput = ref<HTMLInputElement | null>(null);
const editorHost = ref<HTMLElement | null>(null);
const formRef = ref<{ clear: (path?: string) => void } | null>(null);

const form = reactive<{
  title: string;
  category: KnowledgeCategory;
  content: string;
  enabled: boolean;
}>({
  title: "",
  category: "other",
  content: "",
  enabled: true,
});

const categoryLabels = computed<Record<KnowledgeCategory, string>>(() => ({
  architecture: tx("Architettura"),
  domain: tx("Dominio"),
  decisions: tx("Decisioni"),
  conventions: tx("Convenzioni"),
  other: tx("Altro"),
}));

const categoryOptions = computed(() =>
  knowledgeCategories.map((value) => ({
    label: categoryLabels.value[value],
    value,
  })),
);
const categoryFilter = ref<KnowledgeCategory | "all">("all");
const statusFilter = ref<"all" | "enabled" | "disabled">("all");
const filteredKnowledge = computed(() =>
  (data.value?.items ?? []).filter((item) => {
    const matchesCategory =
      categoryFilter.value === "all" || item.category === categoryFilter.value;
    const matchesStatus =
      statusFilter.value === "all" ||
      (statusFilter.value === "enabled" ? item.enabled : !item.enabled);
    return matchesCategory && matchesStatus;
  }),
);
const categoryFilterOptions = computed(() => [
  { label: tx("Tutti"), value: "all" as const },
  ...categoryOptions.value,
]);
const statusFilterOptions = computed(() => [
  { label: tx("Tutti"), value: "all" as const },
  { label: tx("Attivo"), value: "enabled" as const },
  { label: tx("Disattivato"), value: "disabled" as const },
]);

const editorTabs = computed(() => [
  { label: tx("Scrivi"), value: "write", icon: "i-lucide-pencil" },
  { label: tx("Anteprima"), value: "preview", icon: "i-lucide-eye" },
]);

const contentStats = computed(() => {
  const chars = form.content.length;
  const trimmed = form.content.trim();
  const words = trimmed ? trimmed.split(/\s+/).length : 0;
  const tokens = chars ? Math.ceil(chars / 4) : 0;
  return { words, chars, tokens };
});

function formatKiB(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / 1024))} KiB`;
}

function resetEditorState() {
  editorTab.value = "write";
  isFullscreen.value = false;
  isDragging.value = false;
  dragDepth.value = 0;
  importError.value = "";
  action.error.value = "";
  editorOpen.value = true;
  void nextTick(() => {
    formRef.value?.clear();
  });
}

function openCreate() {
  editing.value = null;
  form.title = "";
  form.category = "other";
  form.content = "";
  form.enabled = true;
  resetEditorState();
}

function openEdit(item: KnowledgeItem) {
  editing.value = item;
  form.title = item.title;
  form.category = item.category;
  form.content = item.content;
  form.enabled = item.enabled;
  resetEditorState();
}

function triggerImport() {
  importError.value = "";
  fileInput.value?.click();
}

async function importMarkdownFile(file: File) {
  const validType =
    /\.(md|txt)$/i.test(file.name) ||
    file.type === "text/markdown" ||
    file.type === "text/plain";
  if (!validType) {
    importError.value = tx("Formato non supportato. Usa un file .md o .txt.");
    return;
  }
  if (file.size > MAX_KNOWLEDGE_CONTENT_BYTES) {
    importError.value = tx("Il documento supera il limite di 64 KiB.");
    return;
  }
  const text = (await file.text()).trim();
  if (!text) {
    importError.value = tx("Il file selezionato è vuoto.");
    return;
  }
  if (knowledgeByteLength(text) > MAX_KNOWLEDGE_CONTENT_BYTES) {
    importError.value = tx("Il documento supera il limite di 64 KiB.");
    return;
  }
  form.content = text;
  if (!form.title.trim()) {
    form.title = file.name.replace(/\.(md|txt)$/i, "").slice(0, 160);
  }
  importError.value = "";
  formRef.value?.clear("content");
}

async function onImportFile(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  await importMarkdownFile(file);
}

function onDragEnter() {
  if (action.busy.value) return;
  dragDepth.value += 1;
  isDragging.value = true;
}

function onDragLeave() {
  dragDepth.value = Math.max(0, dragDepth.value - 1);
  if (dragDepth.value === 0) isDragging.value = false;
}

async function onDropFile(event: DragEvent) {
  dragDepth.value = 0;
  isDragging.value = false;
  if (action.busy.value) return;
  const file = event.dataTransfer?.files?.[0];
  if (!file) return;
  await importMarkdownFile(file);
}

type FormatAction =
  "bold" | "italic" | "heading" | "list" | "code" | "link" | "quote";

function applyMarkdownFormat(kind: FormatAction) {
  const textarea = editorHost.value?.querySelector("textarea");
  if (!textarea) return;
  const start = textarea.selectionStart ?? form.content.length;
  const end = textarea.selectionEnd ?? form.content.length;
  const selected = form.content.slice(start, end);
  let replacement = "";
  let selectStartOffset = 0;
  let selectEndOffset = 0;

  if (kind === "bold") {
    const inner = selected || tx("testo");
    replacement = `**${inner}**`;
    selectStartOffset = 2;
    selectEndOffset = 2 + inner.length;
  } else if (kind === "italic") {
    const inner = selected || tx("testo");
    replacement = `*${inner}*`;
    selectStartOffset = 1;
    selectEndOffset = 1 + inner.length;
  } else if (kind === "heading") {
    const inner = selected || tx("Titolo");
    replacement = `## ${inner}`;
    selectStartOffset = 3;
    selectEndOffset = 3 + inner.length;
  } else if (kind === "list") {
    const inner = selected || tx("Elemento");
    replacement = inner
      .split("\n")
      .map((line) => `- ${line}`)
      .join("\n");
    selectStartOffset = 2;
    selectEndOffset = replacement.length;
  } else if (kind === "code") {
    const inner = selected || tx("codice");
    if (inner.includes("\n")) {
      replacement = `\`\`\`\n${inner}\n\`\`\``;
      selectStartOffset = 4;
      selectEndOffset = 4 + inner.length;
    } else {
      replacement = `\`${inner}\``;
      selectStartOffset = 1;
      selectEndOffset = 1 + inner.length;
    }
  } else if (kind === "link") {
    const inner = selected || tx("testo");
    replacement = `[${inner}](https://)`;
    selectStartOffset = inner.length + 3;
    selectEndOffset = replacement.length - 1;
  } else if (kind === "quote") {
    const inner = selected || tx("Citazione");
    replacement = inner
      .split("\n")
      .map((line) => `> ${line}`)
      .join("\n");
    selectStartOffset = 2;
    selectEndOffset = replacement.length;
  }

  form.content =
    form.content.slice(0, start) + replacement + form.content.slice(end);
  void nextTick(() => {
    textarea.focus();
    textarea.setSelectionRange(
      start + selectStartOffset,
      start + selectEndOffset,
    );
  });
}

async function save() {
  await action.run(async () => {
    if (editing.value) {
      await request(`${endpoint.value}/${editing.value.id}`, {
        method: "PATCH",
        headers: { "x-forgia-knowledge-version": editing.value.updatedAt },
        retry: 0,
        body: {
          title: form.title,
          category: form.category,
          content: form.content,
          enabled: form.enabled,
        },
      });
      notifications.show({
        color: "success",
        title: tx("Documento knowledge aggiornato."),
      });
    } else {
      await request(endpoint.value, {
        method: "POST",
        body: {
          title: form.title,
          category: form.category,
          content: form.content,
          enabled: form.enabled,
        },
      });
      notifications.show({
        color: "success",
        title: tx("Documento knowledge creato."),
      });
    }
    editorOpen.value = false;
    await invalidate();
  });
}

async function confirmDelete() {
  if (!deleting.value) return;
  const target = deleting.value;
  await action.run(async () => {
    await request(`${endpoint.value}/${target.id}`, {
      method: "DELETE",
      headers: { "x-forgia-knowledge-version": target.updatedAt },
      retry: 0,
    });
    deleting.value = null;
    notifications.show({
      color: "success",
      title: tx("Documento knowledge eliminato."),
    });
    await invalidate();
  });
}

defineExpose({ openCreate });
</script>

<template>
  <AppSection variant="framed">
    <div class="flex min-w-0 flex-col ds-gap-section">
      <AppNotice
        v-if="error"
        :trigger="error"
        color="error"
        :title="formatActionError(error)"
        :actions="[
          { label: tx('Riprova caricamento'), onClick: () => refetch() },
        ]"
      />
      <AppDataTable
        v-else
        :data="filteredKnowledge"
        :loading="isPending"
        :columns="[
          { accessorKey: 'title', header: tx('Titolo') },
          { accessorKey: 'category', header: tx('Categoria') },
          { accessorKey: 'enabled', header: tx('Interviste') },
          { accessorKey: 'byteLength', header: tx('Dimensione') },
          { id: 'actions', header: tx('Azioni') },
        ]"
      >
        <template #filters>
          <AppSelectMenu
            v-model="categoryFilter"
            :filter-label="tx('Categoria')"
            :items="categoryFilterOptions"
            :aria-label="tx('Categoria')"
            class="w-full sm:w-fit sm:ds-max-w-filter"
          />
          <AppSelectMenu
            v-model="statusFilter"
            :filter-label="tx('Interviste')"
            :items="statusFilterOptions"
            :aria-label="tx('Interviste')"
            class="w-full sm:w-fit sm:ds-max-w-filter"
          />
        </template>
        <template #title-cell="{ row }">
          <button
            type="button"
            class="ds-link ds-font-medium text-left break-words"
            @click="previewing = row.original"
          >
            {{ row.original.title }}
          </button>
        </template>
        <template #category-cell="{ row }">
          <AppStatusBadge status="neutral" icon="i-lucide-tag">
            {{ categoryLabels[row.original.category] }}
          </AppStatusBadge>
        </template>
        <template #enabled-cell="{ row }">
          <AppStatusBadge
            :status="row.original.enabled ? 'success' : 'neutral'"
            :icon="
              row.original.enabled
                ? 'i-lucide-circle-check'
                : 'i-lucide-circle-dot'
            "
          >
            {{ row.original.enabled ? tx("Attivo") : tx("Disattivato") }}
          </AppStatusBadge>
        </template>
        <template #byteLength-cell="{ row }">
          <span class="ds-type-metadata ds-text-muted">
            {{ formatKiB(row.original.byteLength) }}
          </span>
        </template>
        <template #actions-cell="{ row }">
          <AppIconAction
            :disabled="action.busy.value"
            :items="[
              {
                label: tx('Visualizza documento'),
                icon: 'i-lucide-eye',
                onSelect: () => (previewing = row.original),
              },
              ...(data?.canManage
                ? [
                    {
                      label: tx('Modifica documento'),
                      icon: 'i-lucide-pencil',
                      onSelect: () => openEdit(row.original),
                    },
                    {
                      label: tx('Elimina documento'),
                      icon: 'i-lucide-trash-2',
                      color: 'error' as const,
                      onSelect: () => {
                        action.error.value = '';
                        deleting = row.original;
                      },
                    },
                  ]
                : []),
            ]"
          />
        </template>
      </AppDataTable>
    </div>

    <AppModal
      v-model:open="editorOpen"
      :size="isFullscreen ? undefined : 'lg'"
      :fullscreen="isFullscreen"
      :description="
        tx(
          isOrganization
            ? 'Aggiungi documenti Markdown condivisi a livello di organizzazione per ereditarli nelle interviste AI.'
            : 'Aggiungi documenti Markdown di contesto per le interviste AI del progetto.',
        )
      "
      :busy="action.busy.value"
    >
      <template #title>
        <span class="inline-flex items-center ds-gap-related">
          <UIcon name="i-lucide-file-text" class="shrink-0" />
          <span>
            {{ editing ? tx("Modifica documento") : tx("Nuovo documento") }}
          </span>
        </span>
      </template>
      <template #body>
        <div
          @dragenter.prevent="onDragEnter"
          @dragover.prevent
          @dragleave="onDragLeave"
          @drop.prevent="onDropFile"
        >
          <UForm
            ref="formRef"
            :state="form"
            :schema="
              localizedSchema(
                isOrganization
                  ? organizationKnowledgeInputSchema
                  : projectKnowledgeInputSchema,
              )
            "
            :validate-on="['blur']"
            class="ds-stack-section"
            @submit="save"
          >
            <input
              ref="fileInput"
              type="file"
              accept=".md,.txt,text/markdown,text/plain"
              class="sr-only"
              @change="onImportFile"
            />
            <UAlert
              v-if="isDragging"
              color="info"
              icon="i-lucide-upload"
              :title="tx('Rilascia il file .md o .txt per importarlo')"
            />
            <div class="ds-stack-field">
              <div
                class="flex flex-wrap items-center justify-between ds-gap-compact"
              >
                <h3 class="ds-type-section ds-font-semibold">
                  {{ tx("Informazioni documento") }}
                </h3>
                <UButton
                  type="button"
                  size="xs"
                  color="neutral"
                  variant="outline"
                  icon="i-lucide-upload"
                  :disabled="action.busy.value"
                  @click="triggerImport"
                >
                  {{ tx("Importa file") }}
                </UButton>
              </div>
              <AppNotice
                color="error"
                v-if="importError"
                :description="importError"
              />
              <div class="grid grid-cols-1 sm:grid-cols-2 ds-gap-field">
                <UFormField name="title" :label="tx('Titolo')" required>
                  <AppInput
                    v-model="form.title"
                    :maxlength="160"
                    :disabled="action.busy.value"
                    class="w-full"
                  />
                </UFormField>
                <UFormField name="category" :label="tx('Categoria')" required>
                  <AppSelectMenu
                    v-model="form.category"
                    :items="categoryOptions"
                    :disabled="action.busy.value"
                    class="w-full"
                  />
                </UFormField>
              </div>
            </div>
            <div class="ds-stack-related">
              <div class="flex items-center justify-between ds-gap-related">
                <label
                  for="knowledge-content"
                  class="ds-type-body ds-font-medium"
                >
                  {{ tx("Contenuto (Markdown)") }}
                  <span aria-hidden="true">*</span>
                </label>
              </div>
              <AppSection variant="framed">
                <div class="ds-stack-compact">
                  <div
                    class="flex flex-wrap items-center justify-between ds-gap-related ds-pb-compact ds-divider-bottom ds-border"
                  >
                    <div class="flex flex-wrap items-center ds-gap-compact">
                      <UTabs
                        v-model="editorTab"
                        :items="editorTabs"
                        :content="false"
                        size="xs"
                      />
                      <AppToolbar v-if="editorTab === 'write'">
                        <AppIconAction
                          type="button"
                          color="neutral"
                          icon="i-lucide-bold"
                          small-icon
                          :disabled="action.busy.value"
                          @click="applyMarkdownFormat('bold')"
                        >
                          {{ tx("Grassetto") }}
                        </AppIconAction>
                        <AppIconAction
                          type="button"
                          color="neutral"
                          icon="i-lucide-italic"
                          small-icon
                          :disabled="action.busy.value"
                          @click="applyMarkdownFormat('italic')"
                        >
                          {{ tx("Corsivo") }}
                        </AppIconAction>
                        <AppIconAction
                          type="button"
                          color="neutral"
                          icon="i-lucide-heading-2"
                          small-icon
                          :disabled="action.busy.value"
                          @click="applyMarkdownFormat('heading')"
                        >
                          {{ tx("Titolo") }}
                        </AppIconAction>
                        <AppIconAction
                          type="button"
                          color="neutral"
                          icon="i-lucide-list"
                          small-icon
                          :disabled="action.busy.value"
                          @click="applyMarkdownFormat('list')"
                        >
                          {{ tx("Elenco puntato") }}
                        </AppIconAction>
                        <AppIconAction
                          type="button"
                          color="neutral"
                          icon="i-lucide-code"
                          small-icon
                          :disabled="action.busy.value"
                          @click="applyMarkdownFormat('code')"
                        >
                          {{ tx("Codice") }}
                        </AppIconAction>
                        <AppIconAction
                          type="button"
                          color="neutral"
                          icon="i-lucide-link"
                          small-icon
                          :disabled="action.busy.value"
                          @click="applyMarkdownFormat('link')"
                        >
                          {{ tx("Collegamento") }}
                        </AppIconAction>
                        <AppIconAction
                          type="button"
                          color="neutral"
                          icon="i-lucide-quote"
                          small-icon
                          :disabled="action.busy.value"
                          @click="applyMarkdownFormat('quote')"
                        >
                          {{ tx("Citazione") }}
                        </AppIconAction>
                      </AppToolbar>
                    </div>
                    <AppIconAction
                      type="button"
                      color="neutral"
                      :icon="
                        isFullscreen
                          ? 'i-lucide-minimize-2'
                          : 'i-lucide-maximize-2'
                      "
                      small-icon
                      @click="isFullscreen = !isFullscreen"
                    >
                      {{
                        isFullscreen
                          ? tx("Riduci editor")
                          : tx("Espandi a schermo intero")
                      }}
                    </AppIconAction>
                  </div>
                  <UFormField name="content">
                    <AppMarkdown
                      v-if="editorTab === 'preview'"
                      :text="form.content"
                    />
                    <div v-else ref="editorHost">
                      <UTextarea
                        id="knowledge-content"
                        v-model="form.content"
                        :rows="isFullscreen ? 22 : 10"
                        :disabled="action.busy.value"
                        :placeholder="
                          tx(
                            isOrganization
                              ? 'Scrivi in Markdown vincoli, decisioni o regole dell’organizzazione…'
                              : 'Scrivi in Markdown vincoli, decisioni o regole del progetto…',
                          )
                        "
                        class="w-full"
                      />
                    </div>
                  </UFormField>
                  <div
                    class="flex flex-wrap items-center justify-between ds-gap-related ds-pt-compact ds-divider-top ds-border ds-type-metadata ds-text-muted"
                  >
                    <span>
                      {{
                        tx(
                          "{value0} parole · {value1} caratteri · ~{value2} token",
                          {
                            value0: contentStats.words,
                            value1: contentStats.chars,
                            value2: contentStats.tokens,
                          },
                        )
                      }}
                    </span>
                  </div>
                </div>
              </AppSection>
            </div>
            <AppSection variant="framed">
              <div class="flex items-center justify-between ds-gap-field">
                <div class="flex items-center ds-gap-compact min-w-0">
                  <UIcon name="i-lucide-message-square-text" class="shrink-0" />
                  <div class="ds-stack-micro min-w-0">
                    <p class="ds-type-body ds-font-medium">
                      {{ tx("Attivo nelle interviste") }}
                    </p>
                    <p class="ds-type-metadata ds-text-muted">
                      {{
                        tx(
                          isOrganization
                            ? "Includi automaticamente questo documento come contesto nelle interviste AI dell’organizzazione."
                            : "Includi automaticamente questo documento come contesto nelle interviste AI del progetto.",
                        )
                      }}
                    </p>
                  </div>
                </div>
                <UCheckbox
                  v-model="form.enabled"
                  :aria-label="tx('Attivo nelle interviste')"
                  :disabled="action.busy.value"
                  class="shrink-0"
                />
              </div>
            </AppSection>
            <AppNotice
              color="error"
              v-if="action.error.value"
              :description="action.error.value"
            />
            <AppFormActions>
              <UButton
                type="button"
                color="neutral"
                variant="outline"
                :disabled="action.busy.value"
                @click="editorOpen = false"
              >
                {{ tx("Annulla") }}
              </UButton>
              <UButton type="submit" :loading="action.busy.value">
                {{ editing ? tx("Salva modifiche") : tx("Crea documento") }}
              </UButton>
            </AppFormActions>
          </UForm>
        </div>
      </template>
    </AppModal>

    <AppModal
      :open="!!previewing"
      :title="previewing?.title ?? ''"
      @update:open="
        (val) => {
          if (!val) previewing = null;
        }
      "
    >
      <template #body>
        <div v-if="previewing" class="ds-stack-field">
          <div class="flex flex-wrap items-center ds-gap-compact">
            <AppStatusBadge status="neutral" icon="i-lucide-tag">
              {{ categoryLabels[previewing.category] }}
            </AppStatusBadge>
            <AppStatusBadge
              :status="previewing.enabled ? 'success' : 'neutral'"
              :icon="
                previewing.enabled
                  ? 'i-lucide-circle-check'
                  : 'i-lucide-circle-dot'
              "
            >
              {{ previewing.enabled ? tx("Attivo") : tx("Disattivato") }}
            </AppStatusBadge>
            <span class="ds-type-metadata ds-text-muted">
              {{ formatKiB(previewing.byteLength) }}
            </span>
          </div>
          <AppMarkdown :text="previewing.content" />
        </div>
      </template>
    </AppModal>

    <AppConfirmModal
      :open="!!deleting"
      :title="tx('Elimina documento knowledge')"
      :description="
        tx(
          isOrganization
            ? 'Il documento verrà rimosso definitivamente dall’organizzazione e non sarà più incluso nelle future interviste AI.'
            : 'Il documento verrà rimosso definitivamente dal progetto e non sarà più incluso nelle future interviste AI.',
        )
      "
      :confirmation-text="tx('ELIMINA')"
      :confirm-label="tx('Elimina')"
      :cancel-label="tx('Annulla')"
      confirm-color="error"
      :busy="action.busy.value"
      :error="action.error.value"
      @update:open="
        (val) => {
          if (!val) deleting = null;
        }
      "
      @confirm="confirmDelete"
    />
  </AppSection>
</template>
