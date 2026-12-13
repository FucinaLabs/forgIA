import type { AdminOverview } from "./identity";
type AuditEntry = AdminOverview["audit"][number] & {
  capabilityId?: string | null;
  profileName?: string | null;
  profileCustomName?: boolean | null;
};
export interface AuditLog {
  items: AuditEntry[];
  page: number;
  pageSize: number;
  total: number;
  hasMore: boolean;
}
