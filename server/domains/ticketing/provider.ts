import type {
  Ticket,
  TicketPage,
  TicketStatus,
  ExternalTicketProjects,
} from "../../../shared/schemas/ticketing";
export interface TicketingSystemContext {
  apiUrl?: string;
  url: string;
  key: string;
}
export interface TicketingContext extends TicketingSystemContext {
  issueTypeId?: string | null;
  externalProject: string;
}
export interface TicketingProvider {
  readonly id: string;
  readonly supportsHierarchy: boolean;
  identity(context: TicketingSystemContext): Promise<{ userId: string }>;
  projects(
    context: TicketingSystemContext,
    input: { q: string; page: number },
  ): Promise<ExternalTicketProjects>;
  verify(
    context: TicketingContext,
  ): Promise<{ userId: string; projectId: string; projectName: string }>;
  statuses(context: TicketingContext): Promise<TicketStatus[]>;
  search(
    context: TicketingContext,
    input: { q: string; page: number; pageSize: number; statusId: string },
  ): Promise<TicketPage>;
  detail(
    context: TicketingContext,
    id: string,
    options?: { includeComments?: boolean },
  ): Promise<Ticket>;
  write(
    context: TicketingContext,
    input: {
      id?: string;
      expectedVersion?: number;
      title: string;
      description: string;
      parentId?: string;
      parentUrl?: string;
      hierarchyRole?: "parent" | "child";
    },
  ): Promise<Ticket>;
}
