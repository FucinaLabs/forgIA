import { z } from "zod";

const retentionDaysSchema = z.number().int().min(1).max(3650).nullable();

const monitorSettingsSchema = z.strictObject({
  auditEnabled: z.boolean(),
  diagnosticsEnabled: z.boolean(),
  metricsEnabled: z.boolean(),
  auditRetentionDays: retentionDaysSchema,
  diagnosticsRetentionDays: retentionDaysSchema,
  metricsRetentionDays: retentionDaysSchema,
});

export const monitorSettingsPatchSchema = monitorSettingsSchema.partial();

export type MonitorSettings = z.infer<typeof monitorSettingsSchema>;
export type MonitorSettingsPatch = z.infer<typeof monitorSettingsPatchSchema>;
