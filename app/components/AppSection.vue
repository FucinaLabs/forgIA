<script setup lang="ts">
defineProps<{
  title?: string;
  description?: string;
  icon?: string;
  variant?: "plain" | "framed";
}>();
</script>

<template>
  <section
    class="ds-section"
    :class="[
      variant === 'framed' ? 'ds-section-framed' : '',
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
        <h2
          v-if="title"
          :class="[
            icon ? 'flex items-center ds-gap-related' : '',
            'ds-type-section ds-font-semibold',
          ]"
        >
          <UIcon
            v-if="icon"
            :name="icon"
            class="ds-size-icon-large ds-text-link"
            aria-hidden="true"
          />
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
