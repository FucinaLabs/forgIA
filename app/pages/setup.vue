<script setup lang="ts">
const { tx } = useAppLocale();
useHead({
  get title() {
    return tx("Configurazione iniziale · ForgIA");
  },
});
const steps = computed(() => [
  tx("Crea il primo amministratore"),
  tx("Configura l’autenticatore"),
  tx("Invita le persone"),
]);
</script>

<template>
  <section
    class="grid items-center ds-gap-page lg:grid-cols-2 lg:ds-gap-hero-wide"
  >
    <div>
      <AppPageHeading :title="tx('Configurazione iniziale')" />
      <ol
        class="hidden ds-stack-group lg:block"
        :aria-label="tx('Configurazione iniziale')"
      >
        <li
          v-for="(step, index) in steps"
          :key="step"
          class="flex items-center ds-gap-field ds-type-body ds-text-muted"
        >
          <span
            class="grid ds-size-control place-items-center ds-radius-full ds-outline ds-border ds-font-mono ds-type-metadata ds-text-link"
            >0{{ index + 1 }}</span
          >{{ step }}
        </li>
      </ol>
    </div>
    <IdentitySetupForm />
  </section>
</template>
