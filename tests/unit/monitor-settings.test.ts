import test from "node:test";
import assert from "node:assert/strict";
import { monitorSettingsPatchSchema } from "../../shared/schemas/monitor-settings";

test("monitorSettingsPatchSchema accepts valid booleans, custom days, and null", () => {
  assert.deepEqual(
    monitorSettingsPatchSchema.parse({
      auditEnabled: true,
      diagnosticsEnabled: false,
      metricsEnabled: true,
      auditRetentionDays: 365,
      diagnosticsRetentionDays: 142,
      metricsRetentionDays: null,
    }),
    {
      auditEnabled: true,
      diagnosticsEnabled: false,
      metricsEnabled: true,
      auditRetentionDays: 365,
      diagnosticsRetentionDays: 142,
      metricsRetentionDays: null,
    },
  );
  assert.deepEqual(monitorSettingsPatchSchema.parse({}), {});
});

test("monitorSettingsPatchSchema rejects out-of-range days, floats, and extra fields", () => {
  for (const invalid of [
    { auditRetentionDays: 0 },
    { auditRetentionDays: -1 },
    { diagnosticsRetentionDays: 3651 },
    { metricsRetentionDays: 14.5 },
    { auditEnabled: "yes" },
    { unknownField: true },
  ]) {
    assert.equal(monitorSettingsPatchSchema.safeParse(invalid).success, false);
  }
});
