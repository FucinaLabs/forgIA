<script setup lang="ts">
const { collapsed } = useSidebar();
const { tx } = useAppLocale();
const { identity } = useIdentity();
const { palette } = useAppearance();
const authenticated = computed(() => identity.value?.state === "authenticated");
</script>

<template>
  <div
    class="ds-shell relative isolate flex min-h-svh flex-col ds-bg-canvas"
    :class="{ dark: !authenticated && palette !== 'custom' }"
    :data-ds-mode="!authenticated && palette !== 'custom' ? 'dark' : undefined"
    :data-collapsed="collapsed"
  >
    <div v-if="!authenticated" class="ds-auth-background" aria-hidden="true" />
    <a
      href="#main-content"
      class="sr-only focus:not-sr-only focus:absolute focus:ds-layer-overlay focus:ds-bg-canvas focus:ds-p-field"
    >
      {{ tx("Vai al contenuto") }}
    </a>
    <AppSidebar v-if="authenticated" />
    <div
      class="flex min-w-0 flex-1 flex-col"
      :class="{
        'ds-shell-content': authenticated,
      }"
    >
      <header
        class="ds-header flex flex-wrap items-center justify-between ds-gap-related sm:ds-gap-field"
        :class="
          authenticated
            ? 'sticky top-0 ds-layer-header ds-divider-bottom ds-border ds-bg-canvas ds-px-compact ds-py-compact'
            : 'ds-px-group ds-py-group sm:ds-px-wide lg:ds-px-spacious'
        "
      >
        <NavigationHeader v-if="authenticated" />
        <AppLogo v-else />

        <AppLanguageSelect v-if="!authenticated" />
      </header>
      <!-- Keep this slot mounted when MFA changes the shell's appearance. -->
      <main
        id="main-content"
        class="ds-page min-w-0 flex-1"
        :class="authenticated ? '' : 'grid place-items-center'"
      >
        <div
          class="w-full"
          :class="authenticated ? '' : 'mx-auto ds-width-content'"
        >
          <slot />
        </div>
      </main>
    </div>
  </div>
</template>
