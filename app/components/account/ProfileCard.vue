<script setup lang="ts">
const { tx } = useAppLocale();
import type { Person } from "#shared/types/identity";
defineProps<{ person: Person }>();
</script>

<template>
  <AppSection variant="framed" class="min-w-0">
    <div class="flex items-center ds-gap-field">
      <UAvatar :alt="person.name" size="xl" aria-hidden="true" />
      <h2 class="min-w-0 ds-type-section ds-font-semibold break-words">
        {{ person.name }}
      </h2>
    </div>
    <dl class="ds-mt-section divide-y divide-default ds-type-body">
      <div class="grid ds-gap-related ds-py-field sm:ds-grid-description">
        <dt class="ds-text-muted">{{ tx("Email") }}</dt>
        <dd class="break-words">{{ person.email }}</dd>
      </div>
      <div class="grid ds-gap-related ds-py-field sm:ds-grid-description">
        <dt class="ds-text-muted">{{ tx("Ruolo") }}</dt>
        <dd>
          {{
            person.isInstallationAdmin
              ? tx("Amministratore di ForgIA")
              : person.isAdmin
                ? tx("Amministratore dell’organizzazione")
                : tx("Account personale")
          }}
        </dd>
      </div>
      <div class="grid ds-gap-related ds-py-field sm:ds-grid-description">
        <dt class="ds-text-muted">{{ tx("MFA") }}</dt>
        <dd>
          <AppStatusBadge
            :icon="
              person.twoFactorEnabled
                ? 'i-lucide-shield-check'
                : 'i-lucide-shield-alert'
            "
            :status="person.twoFactorEnabled ? 'success' : 'warning'"
          >
            {{ person.twoFactorEnabled ? tx("Attiva") : tx("Da configurare") }}
          </AppStatusBadge>
        </dd>
      </div>
    </dl>
    <UButton
      to="/sicurezza"
      color="neutral"
      variant="outline"
      icon="i-lucide-shield-check"
      class="ds-mt-group"
    >
      {{ tx("Gestisci MFA") }}
    </UButton>
  </AppSection>
</template>
