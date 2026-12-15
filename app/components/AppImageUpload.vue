<script setup lang="ts">
const props = defineProps<{ existingUrl?: string; disabled?: boolean }>();
const model = defineModel<File | null | undefined>();
const { tx } = useAppLocale();
const request = useOrganizationFetch();
const picker = useTemplateRef<HTMLInputElement>("picker");
const canvas = useTemplateRef<HTMLCanvasElement>("canvas");
const image = shallowRef<HTMLImageElement>();
const error = ref("");
const confirmingRemoval = ref(false);
const controls = ref(false);
const zoom = ref(1),
  x = ref(0.5),
  y = ref(0.5);
const changed = ref(false);
const loading = ref(false);
let generation = 0;
let url: string | undefined;
let pending: Promise<void> = Promise.resolve();
let disposed = false;
function clear() {
  if (url) URL.revokeObjectURL(url);
  url = undefined;
  image.value = undefined;
}
function draw() {
  const source = image.value,
    target = canvas.value;
  if (!source || !target) return;
  const aspect = source.naturalWidth / source.naturalHeight;
  const width =
    Math.min(source.naturalWidth, source.naturalHeight * aspect) / zoom.value;
  const height = width / aspect;
  target.width = Math.max(1, Math.round(Math.min(512, width)));
  target.height = Math.max(1, Math.round(target.width / aspect));
  const context = target.getContext("2d");
  context?.clearRect(0, 0, target.width, target.height);
  context?.drawImage(
    source,
    (source.naturalWidth - width) * x.value,
    (source.naturalHeight - height) * y.value,
    width,
    height,
    0,
    0,
    target.width,
    target.height,
  );
}
async function load(blob: Blob) {
  generation += 1;
  clear();
  const current = URL.createObjectURL(blob);
  url = current;
  const source = new Image();
  source.src = current;
  await source.decode();
  if (disposed || url !== current) return;
  if (
    source.naturalWidth * source.naturalHeight > 16_000_000 ||
    source.naturalWidth > 8192 ||
    source.naturalHeight > 8192
  )
    throw new Error("dimensions");
  image.value = source;
  zoom.value = 1;
  x.value = y.value = 0.5;
  await nextTick();
  draw();
}
function select(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0];
  if (!file) return;
  error.value = "";
  if (
    file.size > 2 * 1024 * 1024 ||
    !["image/png", "image/jpeg", "image/webp"].includes(file.type)
  ) {
    error.value = tx("Usa PNG, JPEG o WebP fino a 2 MB.");
    return;
  }
  loading.value = true;
  pending = load(file)
    .then(() => {
      model.value = file;
      changed.value = true;
      controls.value = true;
    })
    .catch(() => {
      clear();
      error.value = tx(
        "Immagine non valida. Usa PNG, JPEG o WebP statici, fino a 16 megapixel.",
      );
    })
    .finally(() => {
      loading.value = false;
    });
  (event.target as HTMLInputElement).value = "";
}
watch([zoom, x, y], () => {
  if (image.value) {
    changed.value = true;
    draw();
  }
});
const dragging = ref(false);
const pointers = new Map<number, { x: number; y: number }>();
let pinch: { distance: number; zoom: number } | undefined;
const distance = () => {
  const [a, b] = [...pointers.values()];
  return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
};
let drag:
  | {
      id: number;
      px: number;
      py: number;
      x: number;
      y: number;
      width: number;
      height: number;
    }
  | undefined;
const clamp = (value: number, min = 0, max = 1) =>
  Math.min(max, Math.max(min, value));
function startDrag(event: PointerEvent) {
  if (!image.value || props.disabled || event.button !== 0) return;
  controls.value = true;
  pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  if (pointers.size === 2) {
    pinch = { distance: distance(), zoom: zoom.value };
    drag = undefined;
    return;
  }
  const rect = canvas.value?.getBoundingClientRect();
  if (!rect) return;
  drag = {
    id: event.pointerId,
    px: event.clientX,
    py: event.clientY,
    x: x.value,
    y: y.value,
    width: rect.width,
    height: rect.height,
  };
  dragging.value = true;
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
}
function moveDrag(event: PointerEvent) {
  if (props.disabled) return;
  if (pointers.has(event.pointerId))
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  if (pinch && pointers.size === 2) {
    zoom.value = clamp(
      (pinch.zoom * distance()) / Math.max(1, pinch.distance),
      1,
      4,
    );
    return;
  }
  if (!drag || drag.id !== event.pointerId || !image.value) return;
  const available = 1 - 1 / zoom.value;
  if (available > 0) {
    x.value = clamp(
      drag.x - (event.clientX - drag.px) / drag.width / zoom.value / available,
    );
    y.value = clamp(
      drag.y - (event.clientY - drag.py) / drag.height / zoom.value / available,
    );
  }
}
function stopDrag(event: PointerEvent) {
  pointers.delete(event.pointerId);
  pinch = undefined;
  drag = undefined;
  dragging.value = false;
}
function wheelZoom(event: WheelEvent) {
  if (!image.value || props.disabled) return;
  event.preventDefault();
  controls.value = true;
  zoom.value = clamp(zoom.value * Math.exp(-event.deltaY * 0.002), 1, 4);
}
function keyboardPan(event: KeyboardEvent) {
  if (!image.value || props.disabled) return;
  const step = event.shiftKey ? 0.1 : 0.02;
  if (event.key === "ArrowLeft") x.value = clamp(x.value + step);
  else if (event.key === "ArrowRight") x.value = clamp(x.value - step);
  else if (event.key === "ArrowUp") y.value = clamp(y.value + step);
  else if (event.key === "ArrowDown") y.value = clamp(y.value - step);
  else if (event.key === "+") zoom.value = clamp(zoom.value + 0.1, 1, 4);
  else if (event.key === "-") zoom.value = clamp(zoom.value - 0.1, 1, 4);
  else return;
  event.preventDefault();
  controls.value = true;
}
function remove() {
  generation += 1;
  clear();
  model.value = null;
  changed.value = false;
  controls.value = false;
  error.value = "";
}
async function prepare() {
  await pending;
  if (disposed) throw new DOMException("Aborted", "AbortError");
  if (error.value) throw new Error(error.value);
  if (!changed.value || !image.value) return model.value;
  draw();
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.value?.toBlob(
      (value) =>
        value
          ? resolve(value)
          : reject(new Error(tx("Immagine non disponibile."))),
      "image/webp",
      0.9,
    ),
  );
  const file = new File([blob], "logo.webp", { type: "image/webp" });
  model.value = file;
  return file;
}
onMounted(() => {
  if (props.existingUrl)
    pending = request<Blob>(props.existingUrl, {
      responseType: "blob",
      retry: 0,
    })
      .then(async (blob) => {
        if (generation === 0 && !disposed) {
          await load(blob);
          changed.value = false;
        }
      })
      .catch(() => {
        error.value = tx("Immagine non disponibile.");
      });
});
onBeforeUnmount(() => {
  disposed = true;
  clear();
});
defineExpose({ prepare });
</script>
<template>
  <div class="ds-stack-compact">
    <div
      class="flex flex-wrap items-center ds-gap-field ds-radius-container ds-outline ds-dropzone ds-border ds-bg-subtle ds-p-field"
    >
      <div
        class="flex shrink-0 items-center justify-center overflow-hidden ds-radius-container ds-outline ds-border ds-bg-canvas"
        :class="[
          controls ? 'ds-image-aspect ds-max-h-picker w-full' : 'ds-size-image',
          image
            ? dragging
              ? 'cursor-grabbing touch-none'
              : 'cursor-grab touch-none'
            : '',
        ]"
        :tabindex="image ? 0 : undefined"
        :aria-label="
          image
            ? tx(
                'Area di ritaglio: trascina per spostare, usa la rotella per lo zoom',
              )
            : undefined
        "
        @pointerdown="startDrag"
        @pointermove="moveDrag"
        @pointerup="stopDrag"
        @pointercancel="stopDrag"
        @lostpointercapture="stopDrag"
        @wheel="wheelZoom"
        @keydown="keyboardPan"
      >
        <canvas
          v-if="image"
          ref="canvas"
          :aria-label="tx('Anteprima immagine')"
          class="max-h-full max-w-full object-contain"
        />
        <UIcon
          v-else
          name="i-lucide-image-plus"
          class="ds-size-avatar ds-text-muted"
          aria-hidden="true"
        />
      </div>
      <div class="min-w-0 flex-1 ds-stack-related">
        <input
          ref="picker"
          type="file"
          :aria-label="tx('Logo')"
          accept="image/png,image/jpeg,image/webp"
          :disabled="disabled || loading"
          class="sr-only"
          @change="select"
        />
        <div class="flex flex-wrap ds-gap-related">
          <UButton
            type="button"
            color="neutral"
            variant="outline"
            icon="i-lucide-upload"
            :disabled="disabled || loading"
            @click="picker?.click()"
            >{{
              image ? tx("Sostituisci immagine") : tx("Carica immagine")
            }}</UButton
          >
          <UButton
            v-if="image"
            type="button"
            color="neutral"
            variant="ghost"
            icon="i-lucide-crop"
            :disabled="disabled || loading"
            @click="controls = !controls"
            >{{ tx("Ritaglia e ridimensiona") }}</UButton
          >
          <UButton
            v-if="image"
            type="button"
            color="error"
            variant="ghost"
            icon="i-lucide-trash-2"
            :disabled="disabled || loading"
            :aria-label="tx('Rimuovi immagine')"
            @click="existingUrl ? (confirmingRemoval = true) : remove()"
          />
        </div>
        <p class="ds-type-metadata ds-text-muted">
          {{ tx("PNG, JPEG o WebP statici, fino a 2 MB e 16 megapixel.") }}
        </p>
      </div>
    </div>
    <AppNotice color="error" :description="error" />
    <AppConfirmModal
      v-model:open="confirmingRemoval"
      :title="tx('Rimuovi immagine')"
      :confirmation-text="tx('RIMUOVI')"
      :confirm-label="tx('Rimuovi')"
      :cancel-label="tx('Annulla')"
      @confirm="
        remove();
        confirmingRemoval = false;
      "
    />
  </div>
</template>
