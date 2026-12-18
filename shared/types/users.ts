import type { z } from "zod";
import type { roleFieldsSchema, roleUpdateSchema } from "../schemas/roles";
import type { systemRoleCatalog } from "../access/system-roles";

export type RoleFields = z.infer<typeof roleFieldsSchema>;
export type RoleUpdate = z.infer<typeof roleUpdateSchema>;
type RoleRecord = RoleFields & {
  id: string;
  revision: number;
  customName: boolean;
  assigned: number;
};
export type SystemRoleRecord = (typeof systemRoleCatalog)[number] & {
  assigned: number;
  revision: number;
  capabilityIds: string[];
};
export interface RoleCatalog {
  items: RoleRecord[];
  systemRoles: SystemRoleRecord[];
}
export interface RoleReference {
  id: string;
  scope: "installation" | "company" | "client" | "project";
  name: string;
  customName?: boolean;
}
export interface RolePeople {
  role: RoleReference;
  items: {
    id: string;
    name: string;
    email: string;
    isInstallationAdmin: boolean;
    clients?: { id: string; name: string }[];
    projects: {
      id: string;
      name: string;
      clientName: string;
      participating: boolean;
    }[];
  }[];
}
