import { z } from "zod";
const positive = (initial: number, min: number, max: number) =>
  z.coerce.number().int().min(min).max(max).default(initial);
const config = z.object({
  FORGIA_RUNNER_MODE: z.enum(["off", "self-hosted", "cloud"]).default("off"),
  FORGIA_RUNNER_PORT: positive(4343, 1, 65535),
  FORGIA_RUNNER_HOST: z
    .string()
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9.-]{0,251}$/)
    .default("forgia"),
  FORGIA_RUNNER_LEASE_SECONDS: positive(90, 6, 900),
  FORGIA_RUNNER_RENEW_SECONDS: positive(20, 1, 240),
  FORGIA_RUNNER_MARGIN_SECONDS: positive(10, 1, 120),
});
export function runnerSettings(environment: NodeJS.ProcessEnv = process.env) {
  const c = config.parse(environment);
  const lease = c.FORGIA_RUNNER_LEASE_SECONDS,
    renew = c.FORGIA_RUNNER_RENEW_SECONDS,
    margin = c.FORGIA_RUNNER_MARGIN_SECONDS;
  if (2 * renew + margin >= lease) throw Error("Invalid runner lease window");
  return {
    mode: c.FORGIA_RUNNER_MODE,
    port: c.FORGIA_RUNNER_PORT,
    host: c.FORGIA_RUNNER_HOST,
    lease,
    renewMs: renew * 1000,
    marginMs: margin * 1000,
  };
}
export const timing = runnerSettings();
