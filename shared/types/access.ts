import type { CapabilityId } from "../access/capabilities";
import type {
  AccessProfile,
  EffectiveCapability,
  GlobalCapabilityId,
  PersonalOverride,
} from "../access/catalog";

interface PersonAccess {
  id: string;
  name: string;
  email: string;
  isAdmin: boolean;
  isInstallationAdmin?: boolean;
  systemCapabilityIds?: string[];
  projectAdminCapabilityIds?: string[];
  revision: number;
  profileIds: string[];
  overrides: PersonalOverride[];
  effective: EffectiveCapability[];
  roleLabels?: string[];
}

export interface PersonAccessInput {
  revision: number;
  profileIds: string[];
  overrides: PersonalOverride[];
}

export interface ProfileAccessInput {
  revision: number;
  capabilityIds: GlobalCapabilityId[];
}

interface AccessAuditEvent {
  id: string;
  actor: string | null;
  target: string;
  action: string;
  createdAt: string;
  details: { capabilityId?: CapabilityId; profileId?: string };
}

export interface AccessOverview {
  profiles: AccessProfile[];
  people: PersonAccess[];
  audit: AccessAuditEvent[];
}
