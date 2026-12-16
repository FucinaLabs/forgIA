<script setup lang="ts">
defineProps<{
  title?: string;
  description?: string;
  variant?: "framed";
}>();
</script>

<template>
  <section
    class="ds-section"
    :class="[
      'ds-section-framed',
      title || description || $slots.heading
        ? 'ds-stack-field ds-section-has-heading'
        : '',
    ]"
  >
    <div
      v-if="title || description || $slots.heading"
      class="ds-section-heading ds-stack-related"
    >
      <slot name="heading">
        <h2 v-if="title" class="ds-type-section ds-font-semibold">
          {{ title }}
        </h2>
        <p v-if="description" class="ds-type-body ds-text-muted">
          {{ description }}
        </p>
      </slot>
    </div>
    <slot />
  </section>
</template>
