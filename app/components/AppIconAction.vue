<script lang="ts">
import { UButton, UTooltip } from "#components";
import { defineComponent, h, type VNode } from "vue";
function text(nodes: VNode[] = []): string {
  return nodes
    .map((node) =>
      typeof node.children === "string"
        ? node.children
        : Array.isArray(node.children)
          ? text(node.children as VNode[])
          : "",
    )
    .join("")
    .trim();
}
export default defineComponent({
  inheritAttrs: false,
  props: {
    icon: { type: String, default: "i-lucide-pencil" },
    smallIcon: { type: Boolean, default: false },
  },
  setup(props, { attrs, slots }) {
    return () => {
      const children = slots.default?.();
      const label = String(attrs["aria-label"] || text(children));
      return h(
        UTooltip,
        {
          text: label,
          disableHoverableContent: true,
          content: { side: "top", sideOffset: 8 },
          ui: { content: "pointer-events-none" },
        },
        {
          default: () =>
            h(
              UButton,
              {
                ...attrs,
                icon: props.icon,
                square: true,
                class: [
                  "ds-icon-action",
                  { "ds-icon-action-small": props.smallIcon },
                  attrs.class,
                ],
                variant: "ghost",
                "aria-label": label,
              },
              { default: () => h("span", { class: "sr-only" }, children) },
            ),
        },
      );
    };
  },
});
</script>
