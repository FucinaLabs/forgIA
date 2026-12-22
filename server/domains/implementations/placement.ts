import { z } from "zod";
import {
  capacitySchema,
  type RunnerCapacity,
} from "../../../shared/schemas/execution";

// Stable namespace of the existing Compose volumes, shared by web replicas.
// Never accept its installation-wide scope from an external offer.
export const composeRunnerId = "00000000-0000-4000-8000-000000000016";

const capacities = z
  .array(capacitySchema)
  .refine(
    (rows) =>
      new Set(rows.map((row) => row.id)).size === rows.length &&
      rows.every((row) => row.id !== composeRunnerId),
  );

// Offers are per-class ceilings after local resource limits. The scheduler
// subtracts concurrent claims under the existing admission lock.
export function availableRunners(
  rows: readonly RunnerCapacity[],
  kind: "interview" | "implementation",
) {
  return capacities
    .parse(rows)
    .filter((row) => row.available && !row.draining && row[kind] > 0)
    .map((row) => ({
      id: row.id,
      organization: row.organizationId,
      capacity: row[kind],
    }));
}
