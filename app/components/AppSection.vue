<script setup lang="ts">
defineProps<{
  title?: string;
  description?: string;
  variant?: "plain" | "surface" | "divided" | "filled" | "framed";
}>();
</script>

<template>
  <section
    class="ds-section"
    :class="[
      variant === 'filled'
        ? 'ds-section-filled'
        : variant === 'framed'
          ? 'ds-section-framed'
          : variant === 'surface'
            ? 'ds-section-surface'
            : variant === 'divided'
              ? 'ds-section-divided'
              : '',
      title || description ? 'ds-stack-field ds-section-has-heading' : '',
    ]"
  >
    <div
      v-if="title || description"
      class="ds-section-heading ds-stack-related"
    >
      <h2 v-if="title" class="ds-type-section ds-font-semibold">{{ title }}</h2>
      <p v-if="description" class="ds-type-body ds-text-muted">
        {{ description }}
      </p>
    </div>
    <slot />
  </section>
</template>
