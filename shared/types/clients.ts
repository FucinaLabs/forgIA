import type { z } from "zod";
import type { ClientCapabilityId } from "../access/clients";
import type {
  clientFieldsSchema,
  clientUpdateSchema,
  clientAccessSchema,
  clientListSchema,
} from "../schemas/clients";

export type ClientFields = z.infer<typeof clientFieldsSchema>;
export type ClientUpdateInput = z.infer<typeof clientUpdateSchema>;
export type ClientAccessInput = z.infer<typeof clientAccessSchema>;
export type ClientListInput = z.infer<typeof clientListSchema>;
export interface ClientRecord extends ClientFields {
  id: string;
  hasPhoto: boolean;
  revision: number;
  deletedAt: string | null;
  capabilities: ClientCapabilityId[];
}
export interface ClientList {
  items: (ClientRecord & { projectCount: number | null })[];
  total: number;
  page: number;
  pageSize: number;
  canCreate: boolean;
}
export interface ClientPerson {
  id: string;
  name: string;
  email: string;
  isAdmin: boolean;
}
export interface ClientAccess {
  revision: number;
  people: (ClientPerson & {
    isManager: boolean;
    isInstallationAdmin: boolean;
    roles: { id: string; name: string; customName: boolean }[];
  })[];
}
