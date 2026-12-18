import type { z } from "zod";
import type {
  adminMetricsResponseSchema,
  metricsBucketSchema,
  metricsScopeSchema,
  metricsWindowSchema,
  runtimeLiveMetricsSchema,
} from "../schemas/metrics";

export type MetricsWindow = z.infer<typeof metricsWindowSchema>;
export type MetricsScope = z.infer<typeof metricsScopeSchema>;
export type RuntimeLiveMetrics = z.infer<typeof runtimeLiveMetricsSchema>;
export type MetricsBucket = z.infer<typeof metricsBucketSchema>;
export type AdminMetricsResponse = z.infer<typeof adminMetricsResponseSchema>;
