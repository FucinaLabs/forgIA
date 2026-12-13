<script setup lang="ts">
import type { ToastProps } from "@nuxt/ui";
defineOptions({ inheritAttrs: false });
const props = defineProps<{
  trigger?: unknown;
  title?: string;
  description?: string;
  color?: string;
  icon?: string;
  actions?: ToastProps["actions"];
}>();
const notification = useAppNotification();
let mounted = false;
function notify() {
  if (mounted) notification.show(props);
}
onMounted(() => {
  mounted = true;
  notify();
});
watch(
  () => [props.title, props.description, props.color, props.trigger],
  notify,
  {
    flush: "post",
  },
);
</script>
<!-- Preserve the SSR comment anchor even though notifications have no inline UI. -->
<template><span v-if="false" /></template>
