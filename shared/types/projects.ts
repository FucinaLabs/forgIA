import type { z } from "zod";
import type {
  ProjectCapabilityId,
  ProjectOverride,
  ProjectProfile,
} from "../access/projects";
import type {
  projectCreateSchema,
  projectFieldsSchema,
  projectUpdateSchema,
  projectListSchema,
  projectAccessSchema,
} from "../schemas/projects";
export type ProjectFields = z.infer<typeof projectFieldsSchema>;
export type ProjectCreateInput = z.infer<typeof projectCreateSchema>;
export type ProjectUpdateInput = z.infer<typeof projectUpdateSchema>;
export type ProjectListInput = z.infer<typeof projectListSchema>;
export type ProjectAccessInput = z.infer<typeof projectAccessSchema>;
export interface ProjectRecord extends ProjectFields {
  id: string;
  clientId: string;
  clientName: string;
  hasPhoto?: boolean;
  clientHasPhoto?: boolean;
  clientRevision?: number;
  revision: number;
  accessRevision: number;
  state: "active" | "archived" | "trash";
  wasArchived: boolean;
  participant: boolean;
  isProjectAdmin: boolean;
  capabilities: ProjectCapabilityId[];
}
export interface ProjectList {
  items: ProjectRecord[];
  total: number;
  page: number;
  pageSize: number;
  canCreate: boolean;
}
export interface ProjectPerson {
  id: string;
  name: string;
  email: string;
  isGlobalAdmin: boolean;
  isInstallationAdmin?: boolean;
  isClientManager?: boolean;
  isProjectAdmin: boolean;
  systemCapabilityIds?: string[];
  companyOverrides?: ProjectOverride[];
  direct: boolean;
  excluded: boolean;
}
export interface ProjectParticipants {
  revision: number;
  people: ProjectPerson[];
}
export interface ProjectAccess {
  revision: number;
  profiles: ProjectProfile[];
  people: never[];
}
export interface ProjectClients {
  items: { id: string; name: string }[];
  page: number;
  pageSize: number;
}
