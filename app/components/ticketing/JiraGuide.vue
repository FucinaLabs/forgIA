<script setup lang="ts">
const { tx } = useAppLocale();
const callback = ref("");
const scopes = "read:jira-work\nwrite:jira-work\nread:jira-user";
const environment =
  "FORGIA_JIRA_CLIENT_ID=CLIENT_ID\nFORGIA_JIRA_CLIENT_SECRET=SECRET";
onMounted(() => {
  callback.value = `${window.location.origin}/api/ticketing/jira/callback`;
});
const open = ref(false);
const tab = ref("setup");
const tabs = computed(() => [
  { label: tx("Configura ForgIA"), value: "setup" },
  { label: tx("Collega il tuo account"), value: "account" },
]);
const steps = computed(() =>
  [
    { label: "1. Prepara il sito Jira Cloud", slot: "step-0" },
    {
      label: "2. Crea l’app ForgIA — amministratore dell’installazione",
      slot: "step-1",
    },
    { label: "3. Registra la callback", slot: "step-2" },
    { label: "4. Aggiungi Jira API e i permessi", slot: "step-3" },
    { label: "5. Configura le credenziali sul server", slot: "step-4" },
    { label: "6. Abilita l’uso da parte di altre persone", slot: "step-5" },
    { label: "7. Collega l’account e il progetto", slot: "step-6" },
    { label: "Se il collegamento non riesce", slot: "step-7" },
  ].map((item) => ({ ...item, label: tx(item.label) })),
);
const personal = computed(() => [
  {
    title: tx("Apri il collegamento Jira"),
    text: tx(
      "In Integrazioni aggiungi il sito https://organizzazione.atlassian.net oppure scegli Collega account Jira sul sistema già presente.",
    ),
  },
  {
    title: tx("Autorizza su Atlassian"),
    text: tx(
      "Premi Apri Atlassian, accedi con il tuo account e scegli lo stesso sito Jira. Conferma i permessi richiesti.",
    ),
  },
  {
    title: tx("Torna in ForgIA"),
    text: tx(
      "Quando compare Collegata, l’account è pronto. Nel progetto scegli il progetto Jira e il tipo di issue da creare. Vedrai i ticket assegnati a te.",
    ),
  },
]);
</script>
<template>
  <UButton color="neutral" variant="outline" @click="open = true">{{
    tx("Guida al collegamento Jira")
  }}</UButton>
  <AppModal
    v-model:open="open"
    size="xl"
    :title="tx('Guida al collegamento Jira')"
  >
    <template #body
      ><div class="ds-stack-section">
        <UTabs v-model="tab" :items="tabs" :content="false" />
        <div v-if="tab === 'account'" class="ds-stack-field">
          <UAlert
            color="info"
            :title="
              tx('Hai già un’app configurata? Ti bastano questi tre passaggi.')
            "
            :description="
              tx(
                'Ogni persona autorizza il proprio account. Non servono nuove app, Client ID o token API personali.',
              )
            "
          />
          <UCard v-for="(step, index) in personal" :key="index">
            <div class="flex items-start ds-gap-field">
              <UBadge color="primary" variant="subtle">{{ index + 1 }}</UBadge>
              <div class="min-w-0 ds-stack-related">
                <h3 class="ds-type-section ds-font-semibold">
                  {{ step.title }}
                </h3>
                <p class="ds-type-body ds-text-muted">{{ step.text }}</p>
              </div>
            </div>
          </UCard>
          <UButton color="neutral" variant="link" @click="tab = 'setup'">{{
            tx("Il login non è configurato? Apri la guida per l’amministratore")
          }}</UButton>
        </div>
        <div v-else class="ds-stack-field">
          <UAlert
            color="info"
            :title="tx('Una sola app per tutta l’installazione')"
            :description="
              tx(
                'Questi passaggi spettano all’amministratore del server. Dopo la configurazione, ogni persona usa Collega il tuo account.',
              )
            "
          />
          <UAccordion :items="steps" type="multiple">
            <template #step-0
              ><div class="ds-stack-field ds-type-body ds-p-compact">
                <p>
                  {{
                    tx(
                      "Apri Jira e copia soltanto l’indirizzo iniziale del sito, ad esempio https://organizzazione.atlassian.net, senza /jira o altri percorsi. Inseriscilo nel campo URL Jira Cloud; il nome del collegamento è libero. Se non hai un sito, crealo dalla pagina Jira Free. Jira Data Center e i container locali non sono supportati da questo collegamento.",
                    )
                  }}
                </p>
                <UButton
                  to="https://www.atlassian.com/try/cloud/signup?bundle=jira-software&edition=free"
                  target="_blank"
                  rel="noopener noreferrer"
                  variant="link"
                  icon="i-lucide-external-link"
                  >{{ tx("Crea un sito Jira Cloud") }}</UButton
                >
              </div></template
            >
            <template #step-1
              ><div class="ds-stack-field ds-type-body ds-p-compact">
                <p>
                  {{
                    tx(
                      "Accedi alla console sviluppatori Atlassian. Se l’installazione ha già un’app OAuth, riutilizzala. Altrimenti scegli Create → OAuth 2.0 integration, assegna un nome come ForgIA, seleziona Resource-level per limitare il consenso al sito scelto, leggi e accetta i termini e premi Create.",
                    )
                  }}
                </p>
                <UButton
                  to="https://developer.atlassian.com/console/myapps/"
                  target="_blank"
                  rel="noopener noreferrer"
                  variant="link"
                  icon="i-lucide-external-link"
                  >{{ tx("Apri la console sviluppatori") }}</UButton
                >
              </div></template
            >
            <template #step-2
              ><div class="ds-stack-field ds-type-body ds-p-compact">
                <p>
                  {{
                    tx(
                      "Nell’app apri Authorization → OAuth 2.0 (3LO) → Configure. Incolla la callback seguente e premi Save changes. Il dominio deve coincidere con FORGIA_URL sul server e con l’indirizzo usato per aprire ForgIA; la callback non è l’URL del sito Jira.",
                    )
                  }}
                </p>
                <code
                  v-if="callback"
                  class="block ds-font-mono whitespace-pre-wrap break-all select-all ds-bg-surface ds-p-compact ds-radius-container"
                  >{{ callback }}</code
                >
                <p class="ds-text-muted">
                  {{
                    tx(
                      "La callback è FORGIA_URL seguito da /api/ticketing/jira/callback.",
                    )
                  }}
                </p>
              </div></template
            >
            <template #step-3
              ><div class="ds-stack-field ds-type-body ds-p-compact">
                <p>
                  {{
                    tx(
                      "Apri Permissions (oppure Add APIs nell’avviso Your app doesn’t have any APIs). Nella riga Jira API premi Add, poi Configure. Nei Classic scopes aggiungi esattamente i tre permessi seguenti e salva.",
                    )
                  }}
                </p>
                <code
                  class="block ds-font-mono whitespace-pre-wrap break-all select-all ds-bg-surface ds-p-compact ds-radius-container"
                  >{{ scopes }}</code
                >
                <p class="ds-text-muted">
                  {{
                    tx(
                      "ForgIA richiede anche offline_access durante il login per rinnovare l’accesso: non è un quarto Classic scope da cercare nella lista Jira API.",
                    )
                  }}
                </p>
              </div></template
            >
            <template #step-4
              ><div class="ds-stack-field ds-type-body ds-p-compact">
                <p>
                  {{
                    tx(
                      "In Settings dell’app trovi Client ID e Secret. L’amministratore dell’installazione li inserisce nel file .env del server ForgIA usando queste variabili, sostituendo i segnaposto. Non incollarli in questa finestra, in chat o nel repository. Non modificare le altre credenziali.",
                    )
                  }}
                </p>
                <code
                  class="block ds-font-mono whitespace-pre-wrap break-all select-all ds-bg-surface ds-p-compact ds-radius-container"
                  >{{ environment }}</code
                >
                <p class="ds-text-muted">
                  {{
                    tx(
                      "Applica poi la configurazione ricreando soltanto il servizio web con gli stessi file Compose dell’installazione, senza interrompere interviste o pubblicazioni attive. Un semplice aggiornamento della pagina non carica le nuove variabili. Se non gestisci il server, chiedi questo passaggio al suo amministratore.",
                    )
                  }}
                </p>
              </div></template
            >
            <template #step-5
              ><div class="ds-stack-field ds-type-body ds-p-compact">
                <p>
                  {{
                    tx(
                      "Per la prima prova usa l’account Atlassian che ha creato l’app. Prima di collegare altri utenti, apri Distribution e attiva Enable sharing, completando i campi richiesti. Tutti usano la stessa app ForgIA e autorizzano soltanto il proprio account.",
                    )
                  }}
                </p>
              </div></template
            >
            <template #step-6
              ><div class="ds-stack-field ds-type-body ds-p-compact">
                <p>
                  {{
                    tx(
                      "Torna in ForgIA, aggiungi il sito o riapri Collega account Jira e premi Apri Atlassian. Accedi, seleziona lo stesso sito inserito nel collegamento e autorizza i permessi. Torna in ForgIA: il dialogo si aggiorna automaticamente e la riga mostra Collegata. Nel progetto ForgIA, apri Ticket → Associa progetto al ticketing, scegli Jira, il progetto esterno e il tipo di issue da creare.",
                    )
                  }}
                </p>
              </div></template
            >
            <template #step-7
              ><div class="ds-stack-field ds-type-body ds-p-compact">
                <p>
                  {{
                    tx(
                      "“Il login Jira non è configurato” indica credenziali mancanti sul server: verifica il passaggio 5. Per errori di callback confronta l’URL completo del passaggio 3. Se il consenso non si completa, controlla il sito selezionato, i tre permessi e la condivisione dell’app, poi riapri il collegamento e riprova. “Autorizza il tuo account Atlassian…” è un’istruzione, non un errore: usa Apri Atlassian.",
                    )
                  }}
                </p>
              </div></template
            >
          </UAccordion>
          <UButton
            to="https://developer.atlassian.com/cloud/jira/platform/oauth-2-3lo-apps/"
            target="_blank"
            rel="noopener noreferrer"
            variant="link"
            icon="i-lucide-external-link"
            >{{ tx("Documentazione ufficiale OAuth Atlassian") }}</UButton
          >
        </div>
      </div></template
    >
  </AppModal>
</template>
