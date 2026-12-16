import type { GlobalCapabilityId } from "../access/catalog";

export interface Person {
  id: string;
  name: string;
  email: string;
  isAdmin: boolean;
  isInstallationAdmin?: boolean;
  twoFactorEnabled: boolean;
  createdAt?: string;
}

export interface Identity {
  state: "setup" | "anonymous" | "enroll" | "reauthenticate" | "authenticated";
  instanceName: string;
  organizationId?: string;
  organizations?: import("./organizations").OrganizationSummary[];
  companyId?: string;
  companies?: import("./organizations").OrganizationSummary[];
  user: Person | null;
  capabilities: GlobalCapabilityId[];
  preview?: {
    actor: Person;
    expiresInMinutes: number;
    mode: "user" | "role";
    roleName?: string;
  };
}

interface Invitation {
  id: string;
  email: string;
  expiresAt: string;
  createdAt: string;
  status: "pending" | "accepted" | "revoked" | "expired";
  deliveryStatus: string;
}

export interface AdminOverview {
  people: Person[];
  invitations: Invitation[];
  settings: {
    name: string;
    description: string;
    invitationTtlHours: number;
    smtpConfigured: boolean;
  };
  audit: {
    id: string;
    action: string;
    actor: string | null;
    target: string | null;
    createdAt: string;
  }[];
}

export interface InstanceSettingsInput {
  name: string;
  description: string;
  invitationTtlHours: number;
}
