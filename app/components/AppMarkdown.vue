<script lang="ts">
import { defineComponent, h } from "vue";
import { renderMarkdown } from "~/utils/markdown";

export default defineComponent({
  props: { text: { type: String, required: true } },
  setup(props) {
    return () => h("div", { class: "ds-markdown" }, renderMarkdown(props.text));
  },
});
</script>
