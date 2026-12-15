<script setup lang="ts">
const { designUi } = useDesignSystem();
const { collapsed } = useSidebar();
const { tx } = useAppLocale();
import type { DropdownMenuItem } from "@nuxt/ui";

const { identity, clearIdentity } = useIdentity();
const { stop: stopImpersonation, busy: impersonationBusy } = useImpersonation();
const { run, busy, error } = useAction();
const router = useRouter();
const appearanceOpen = ref(false);
const accountRole = computed(() =>
  identity.value?.user?.isInstallationAdmin
    ? tx("Amministratore di ForgIA")
    : identity.value?.user?.isAdmin
      ? tx("Amministratore dell’organizzazione")
      : tx("Account personale"),
);
const compactRole = computed(() =>
  identity.value?.preview?.mode === "role"
    ? tx("Anteprima ruolo")
    : identity.value?.user?.isInstallationAdmin
      ? tx("Admin ForgIA")
      : identity.value?.user?.isAdmin
        ? tx("Admin organizzazione")
        : tx("Account personale"),
);
const items = computed<DropdownMenuItem[][]>(() => [
  [
    {
      type: "label",
      label: identity.value?.user?.name,
      description: identity.value?.user?.email,
    },
    {
      type: "label",
      label: identity.value?.preview ? compactRole.value : accountRole.value,
    },
  ],
  ...(identity.value?.preview
    ? [
        [
          {
            label: tx("Torna al mio account"),
            icon: "i-lucide-undo-2",
            loading: impersonationBusy.value,
            disabled: impersonationBusy.value,
            onSelect: () => void stopImpersonation(),
          },
        ],
      ]
    : []),
  [
    {
      get label() {
        return tx("Profilo");
      },
      icon: "i-lucide-user-round",
      to: "/profilo",
    },
    {
      get label() {
        return tx("Sicurezza");
      },
      icon: "i-lucide-shield-check",
      to: "/sicurezza",
    },
    {
      label: tx("Aspetto"),
      icon: "i-lucide-palette",
      onSelect: () => {
        appearanceOpen.value = true;
      },
    },
  ],
  [
    {
      get label() {
        return tx("Esci");
      },
      icon: "i-lucide-log-out",
      color: "error",
      loading: busy.value,
      disabled: busy.value,
      onSelect: () => void logout(),
    },
  ],
]);

async function logout() {
  await run(async () => {
    await $fetch("/api/auth/sign-out", { method: "POST", body: {}, retry: 0 });
    clearIdentity();
    // Logout must interrupt even a navigation whose async middleware is still pending.
    await router.replace("/accesso");
  });
}
</script>

<template>
  <div
    class="min-w-0"
    :class="identity?.preview ? 'flex items-center ds-gap-micro' : ''"
  >
    <UDropdownMenu
      class="min-w-0 flex-1"
      :items="items"
      :content="{ side: 'top', align: 'end', collisionPadding: 16 }"
      :ui="designUi.accountMenu"
    >
      <UButton
        color="neutral"
        variant="ghost"
        :aria-label="tx('Menu account')"
        :title="`${identity?.user?.name || ''} · ${identity?.preview ? compactRole : accountRole}`"
        :loading="busy"
        :disabled="busy"
        class="ds-w-control min-w-0 justify-center ds-gap-related ds-px-related md:w-full md:justify-start"
      >
        <UAvatar
          :alt="identity?.user?.name"
          size="sm"
          :class="collapsed ? 'shrink-0' : 'shrink-0 md:hidden'"
          aria-hidden="true"
        />
        <span
          v-if="!collapsed"
          class="hidden min-w-0 flex-1 text-left md:block"
        >
          <span class="block truncate ds-font-medium">{{
            identity?.user?.name
          }}</span>
          <span
            class="ds-mt-micro block truncate ds-type-metadata ds-text-muted"
            >{{ compactRole }}</span
          >
        </span>
        <UIcon
          v-if="!collapsed"
          name="i-lucide-chevrons-up-down"
          class="hidden ds-size-icon shrink-0 ds-text-muted md:block"
          aria-hidden="true"
        />
      </UButton>
    </UDropdownMenu>
    <UTooltip
      v-if="identity?.preview && !collapsed"
      :text="tx('Torna al mio account')"
    >
      <UButton
        icon="i-lucide-undo-2"
        color="neutral"
        variant="ghost"
        size="sm"
        :aria-label="tx('Torna al mio account')"
        :loading="impersonationBusy"
        :disabled="impersonationBusy"
        class="shrink-0"
        @click="stopImpersonation"
      />
    </UTooltip>
    <AccountAppearanceDialog v-model:open="appearanceOpen" />
    <AppNotice color="error" :description="error" />
  </div>
</template>
