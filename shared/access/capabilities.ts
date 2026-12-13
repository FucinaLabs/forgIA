import { globalCapabilityIds } from "./catalog";
import { clientCapabilityIds } from "./clients";
import { projectCapabilityIds } from "./projects";

export const allCapabilityIds = [
  ...globalCapabilityIds,
  ...clientCapabilityIds,
  ...projectCapabilityIds,
] as const;
export type CapabilityId = (typeof allCapabilityIds)[number];
