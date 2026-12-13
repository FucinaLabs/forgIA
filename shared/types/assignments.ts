import type { z } from "zod";
import type { roleAssignmentsSchema } from "../schemas/assignments";
export type RoleAssignmentsInput = z.infer<typeof roleAssignmentsSchema>;
export interface RoleAssignments {
  person: { id: string; name: string; email: string };
  assignments: RoleAssignmentsInput;
  canAssignInstallation: boolean;
  clients: { id: string; name: string; deleted: boolean }[];
  projects: {
    id: string;
    name: string;
    clientName: string;
    state: "active" | "archived" | "trash";
  }[];
}
