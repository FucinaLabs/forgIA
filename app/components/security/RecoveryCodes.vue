<script setup lang="ts">
const { tx } = useAppLocale();
const props = defineProps<{ codes: string[]; email: string }>();
defineEmits<{ complete: [] }>();
const saved = ref(false);
function download() {
  const url = URL.createObjectURL(
    new Blob(
      [
        tx(
          "ForgIA · {value0}\nCodici di recupero personali (ciascuno utilizzabile una sola volta)\n\n{value1}\n",
          { value0: props.email, value1: props.codes.join("\n") },
        ),
      ],
      { type: "text/plain" },
    ),
  );
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "forgia-codici-recupero.txt";
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
</script>

<template>
  <AppSection variant="framed">
    <UIcon
      name="i-lucide-shield-check"
      class="ds-mb-field ds-size-control-compact ds-text-link"
      aria-hidden="true"
    />
    <h2 class="ds-type-section ds-font-semibold">
      {{ tx("Conserva i codici di recupero") }}
    </h2>
    <p class="ds-mt-compact ds-type-body ds-text-muted">
      {{
        tx(
          "Ogni codice sostituisce il codice dell’app per un solo accesso. Salvali in un posto sicuro, separato dalla password.",
        )
      }}
    </p>
    <div class="backup-codes ds-my-section grid grid-cols-2 ds-gap-compact">
      <code
        v-for="code in codes"
        :key="code"
        class="ds-radius-container ds-outline ds-border ds-bg-surface ds-p-compact text-center ds-type-body"
        >{{ code }}</code
      >
    </div>
    <UButton color="neutral" variant="outline" @click="download">
      {{ tx("Scarica i codici") }}
    </UButton>
    <UCheckbox
      v-model="saved"
      :label="tx('Ho conservato i codici in un posto sicuro.')"
      class="ds-my-section"
    />
    <UButton
      v-if="saved"
      to="/"
      trailing-icon="i-lucide-arrow-right"
      @click="$emit('complete')"
    >
      {{ tx("Vai alla panoramica") }}
    </UButton>
    <p v-else class="ds-type-metadata ds-text-muted">
      {{ tx("Conferma di averli conservati per continuare.") }}
    </p>
  </AppSection>
</template>
