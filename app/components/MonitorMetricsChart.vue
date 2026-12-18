<script setup lang="ts">
import type { MetricsBucket, MetricsWindow } from "#shared/types/metrics";

const props = defineProps<{
  title: string;
  subtitle?: string;
  kind: "turns" | "latency";
  window: MetricsWindow;
  series: MetricsBucket[];
}>();

const { tx } = useAppLocale();

function formatBucketLabel(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  if (props.window === "7d" || props.window === "30d") {
    return date.toISOString().slice(5, 10);
  }
  return date.toISOString().slice(11, 16);
}

const maxValue = computed(() => {
  if (!props.series.length) return 1;
  if (props.kind === "turns") {
    return Math.max(1, ...props.series.map((item) => item.total));
  }
  return Math.max(
    1,
    ...props.series.map((item) =>
      Math.max(item.p95DurationMs, item.avgDurationMs),
    ),
  );
});

const barLayout = computed(() => {
  const count = props.series.length || 1;
  const width = 600;
  const height = 160;
  const slotWidth = width / count;
  const barWidth = Math.max(4, Math.min(28, slotWidth * 0.68));
  const max = maxValue.value;
  return props.series.map((item, index) => ({
    item,
    x: index * slotWidth + (slotWidth - barWidth) / 2,
    barWidth,
    height,
    max,
    label: formatBucketLabel(item.bucket),
  }));
});

const turnBars = computed(() => {
  if (props.kind !== "turns") return [];
  return barLayout.value.map(({ item, x, barWidth, height, max, label }) => {
    const okHeight = (item.succeeded / max) * height;
    const busyHeight = (item.busy / max) * height;
    const errHeight = ((item.timeout + item.failed) / max) * height;
    const errY = height - errHeight;
    const busyY = errY - busyHeight;
    const okY = busyY - okHeight;
    return {
      key: item.bucket,
      label,
      x,
      barWidth,
      okY,
      okHeight,
      busyY,
      busyHeight,
      errY,
      errHeight,
      tooltip: `${label} · ${tx("Riusciti")}: ${item.succeeded}, ${tx("Busy")}: ${item.busy}, ${tx("Errori/Timeout")}: ${item.timeout + item.failed}`,
    };
  });
});

const latencyBars = computed(() => {
  if (props.kind !== "latency") return [];
  return barLayout.value.map(({ item, x, barWidth, height, max, label }) => {
    const avgHeight = (item.avgDurationMs / max) * height;
    const p95Height = (item.p95DurationMs / max) * height;
    return {
      key: item.bucket,
      label,
      x,
      barWidth,
      avgY: height - avgHeight,
      avgHeight,
      p95Y: height - p95Height,
      p95Height,
      tooltip: `${label} · ${tx("Media")}: ${item.avgDurationMs} ms, P95: ${item.p95DurationMs} ms`,
    };
  });
});

const xLabels = computed(() => {
  if (!props.series.length) return [];
  const first = formatBucketLabel(props.series[0]!.bucket);
  const mid = formatBucketLabel(
    props.series[Math.floor(props.series.length / 2)]!.bucket,
  );
  const last = formatBucketLabel(props.series[props.series.length - 1]!.bucket);
  return [first, mid, last];
});
</script>

<template>
  <div
    class="ds-bg-elevated ds-outline ds-border ds-radius-container ds-p-related flex min-w-0 flex-col ds-gap-related"
  >
    <div class="flex flex-wrap items-baseline justify-between ds-gap-micro">
      <div class="min-w-0">
        <h3 class="ds-type-section">{{ title }}</h3>
        <p v-if="subtitle" class="ds-type-metadata ds-text-muted">
          {{ subtitle }}
        </p>
      </div>
      <span class="ds-type-metadata ds-text-muted ds-font-mono">
        {{
          kind === "turns"
            ? tx("Picco: {value}", { value: maxValue })
            : tx("Picco: {value} ms", { value: maxValue })
        }}
      </span>
    </div>

    <svg
      viewBox="0 0 600 164"
      class="w-full"
      role="img"
      :aria-label="title"
      preserveAspectRatio="none"
    >
      <line
        v-for="y in [40, 80, 120]"
        :key="y"
        x1="0"
        :y1="y"
        x2="600"
        :y2="y"
        stroke="currentColor"
        stroke-opacity="0.08"
        stroke-dasharray="4 4"
      />
      <line
        x1="0"
        y1="160"
        x2="600"
        y2="160"
        stroke="currentColor"
        stroke-opacity="0.16"
      />

      <template v-if="kind === 'turns'">
        <g v-for="bar in turnBars" :key="bar.key">
          <title>{{ bar.tooltip }}</title>
          <rect
            v-if="bar.okHeight > 0"
            :x="bar.x"
            :y="bar.okY"
            :width="bar.barWidth"
            :height="bar.okHeight"
            rx="2"
            fill="currentColor"
            fill-opacity="0.72"
          />
          <rect
            v-if="bar.busyHeight > 0"
            :x="bar.x"
            :y="bar.busyY"
            :width="bar.barWidth"
            :height="bar.busyHeight"
            rx="2"
            class="ds-status-warning"
            fill="currentColor"
            fill-opacity="0.85"
          />
          <rect
            v-if="bar.errHeight > 0"
            :x="bar.x"
            :y="bar.errY"
            :width="bar.barWidth"
            :height="bar.errHeight"
            rx="2"
            class="ds-status-danger"
            fill="currentColor"
            fill-opacity="0.85"
          />
        </g>
      </template>
      <template v-else>
        <g v-for="bar in latencyBars" :key="bar.key">
          <title>{{ bar.tooltip }}</title>
          <rect
            v-if="bar.p95Height > 0"
            :x="bar.x"
            :y="bar.p95Y"
            :width="bar.barWidth"
            :height="bar.p95Height"
            rx="2"
            fill="currentColor"
            fill-opacity="0.24"
          />
          <rect
            v-if="bar.avgHeight > 0"
            :x="bar.x"
            :y="bar.avgY"
            :width="bar.barWidth"
            :height="bar.avgHeight"
            rx="2"
            fill="currentColor"
            fill-opacity="0.78"
          />
        </g>
      </template>
    </svg>

    <div
      v-if="xLabels.length"
      class="flex items-center justify-between ds-type-metadata ds-text-muted ds-font-mono"
    >
      <span>{{ xLabels[0] }}</span>
      <span>{{ xLabels[1] }}</span>
      <span>{{ xLabels[2] }}</span>
    </div>

    <div class="flex flex-wrap items-center ds-gap-related ds-type-metadata">
      <template v-if="kind === 'turns'">
        <UBadge color="neutral" variant="soft">{{ tx("Riusciti") }}</UBadge>
        <UBadge color="warning" variant="soft">{{ tx("Runtime busy") }}</UBadge>
        <UBadge color="error" variant="soft">{{
          tx("Timeout / Errori")
        }}</UBadge>
      </template>
      <template v-else>
        <UBadge color="neutral" variant="soft">{{
          tx("Latenza media")
        }}</UBadge>
        <UBadge color="neutral" variant="outline">{{ tx("P95") }}</UBadge>
      </template>
    </div>
  </div>
</template>
