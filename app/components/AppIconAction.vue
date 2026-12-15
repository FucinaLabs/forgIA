<script lang="ts">
import { UButton, UTooltip } from "#components";
import type { DropdownMenuItem } from "@nuxt/ui";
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
const AppIconAction = defineComponent({
  inheritAttrs: false,
  props: {
    items: { type: Array as () => DropdownMenuItem[], default: undefined },
    disabled: { type: Boolean, default: false },
    icon: { type: String, default: "i-lucide-pencil" },
    smallIcon: { type: Boolean, default: false },
  },
  setup(props, { attrs, slots }) {
    return (): VNode => {
      if (props.items)
        return h(
          "div",
          { class: ["flex flex-wrap items-center ds-gap-micro", attrs.class] },
          props.items.map((item, index): VNode =>
            h(
              AppIconAction,
              {
                key: index,
                icon: item.icon || "i-lucide-pencil",
                disabled: props.disabled || item.disabled,
                color: item.color || "neutral",
                onClick: (event: Event) => item.onSelect?.(event),
              },
              { default: () => item.label },
            ),
          ),
        );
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
                disabled: props.disabled,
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
export default AppIconAction;
</script>
