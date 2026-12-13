import { z } from "zod";
const interfaceDensitySchema = z.enum(["compact", "standard", "large"]);
export type InterfaceDensity = z.infer<typeof interfaceDensitySchema>;
export function interfaceDensity(value: unknown): InterfaceDensity {
  const parsed = interfaceDensitySchema.safeParse(value);
  return parsed.success ? parsed.data : "compact";
}
/** Legacy keys and nominal body sizes remain compatible with saved cookies. */
export const densityProfiles = {
  compact: {
    body: 13,
    line: 18,
    title: 24,
    titleLine: 32,
    section: 16,
    control: 32,
    row: 36,
    cellY: 8,
    cellX: 12,
    page: 16,
    gap: 16,
    card: 12,
    field: 12,
    icon: 16,
    avatar: 24,
  },
  standard: {
    body: 14,
    line: 20,
    title: 28,
    titleLine: 36,
    section: 18,
    control: 36,
    row: 44,
    cellY: 12,
    cellX: 16,
    page: 24,
    gap: 24,
    card: 16,
    field: 16,
    icon: 16,
    avatar: 28,
  },
  large: {
    body: 16,
    line: 24,
    title: 30,
    titleLine: 38,
    section: 20,
    control: 40,
    row: 52,
    cellY: 12,
    cellX: 20,
    page: 32,
    gap: 32,
    card: 24,
    field: 20,
    icon: 20,
    avatar: 32,
  },
} as const;
export function densityVariables(
  value: InterfaceDensity,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(densityProfiles[value]).map(([key, size]) => [
      `--ds-${key}`,
      `${size / 16}rem`,
    ]),
  );
}
