import { pageSizeSchema } from "./pagination";
import type { TicketingProviderId } from "../ticketing/providers";
import { z } from "zod";
export const ticketingSystemSchema = z.object({
  name: z.string().trim().min(1).max(160),
  provider: z.enum(["redmine", "gitlab", "github", "jira"]),
  url: z.string().trim().url().max(2048),
});
export const ticketingConnectionSchema = z.object({
  issueTypeId: z
    .string()
    .regex(/^\d{1,15}$/)
    .optional(),
  systemId: z.uuid(),
  externalProject: z
    .string()
    .trim()
    .regex(
      /^(?:[a-zA-Z0-9_-]{1,100}|[a-zA-Z0-9_-]{1,100}\/[a-zA-Z0-9_.-]{1,100})$/,
    ),
});
export const ticketingProjectSearchSchema = z.object({
  q: z.string().trim().max(160).default(""),
  page: z.coerce.number().int().min(1).max(10000).default(1),
});
export interface TicketingSystem extends z.infer<typeof ticketingSystemSchema> {
  id: string;
  revision: number;
  hasCredential: boolean;
  connections: number;
}
interface ExternalTicketProject {
  id: string;
  name: string;
  identifier: string;
}
export interface ExternalTicketProjects {
  items: ExternalTicketProject[];
  total: number | null;
  hasMore?: boolean;
}
export const ticketingCredentialSchema = z.object({
  key: z
    .string()
    .trim()
    .min(1)
    .max(512)
    .regex(/^[\x21-\x7e]+$/),
});
export const ticketSearchSchema = z.object({
  statusId: z
    .string()
    .max(100)
    .regex(/^[a-zA-Z0-9_-]*$/)
    .default(""),
  q: z.string().trim().max(160).default(""),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  pageSize: pageSizeSchema.default(20),
});
export type TicketingConnectionInput = z.infer<
  typeof ticketingConnectionSchema
>;
export interface TicketingConnection extends Omit<
  TicketingConnectionInput,
  "issueTypeId"
> {
  issueTypeId?: string | null;
  name: string;
  provider: TicketingProviderId;
  url: string;
  id: string;
  revision: number;
  hasCredential: boolean;
}
interface TicketComment {
  author: string;
  body: string;
  createdAt: string;
}
export interface Ticket {
  revisionTag?: string;
  lockVersion?: number;
  id: string;
  parentId?: string;
  subject: string;
  status: string;
  priority: string;
  updatedAt: string;
  url: string;
  description?: string;
  comments?: TicketComment[];
}
export interface TicketPage {
  items: Ticket[];
  total: number | null;
  hasMore?: boolean;
  projectName: string;
  projectUrl: string;
}
export interface TicketStatus {
  id: string;
  name: string;
}
