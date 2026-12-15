import type { CapabilityId } from "./capabilities";
export const globalCapabilityIds = [
  "clients.view",
  "projects.view",
  "integrations.view",
  "people.invite",
  "clients.create",
  "ticketing.systems.manage",
] as const;

export type GlobalCapabilityId = (typeof globalCapabilityIds)[number];

export const globalCapabilityCatalog = [
  {
    id: "clients.view",
    label: "Vedere la sezione Clienti",
    description: "Consultare l’elenco e le schede dei clienti accessibili.",
    module: "Clienti",
    available: true,
  },
  {
    id: "projects.view",
    label: "Vedere la sezione Progetti",
    description: "Consultare l’elenco e le schede dei progetti accessibili.",
    module: "Progetti",
    available: true,
  },
  {
    id: "integrations.view",
    label: "Vedere la sezione Integrazioni",
    description: "Consultare i sistemi collegati nell’organizzazione.",
    module: "Integrazioni",
    available: true,
  },
  {
    id: "people.invite",
    label: "Invitare persone",
    description: "Invitare nuovi account nell’installazione.",
    module: "Persone",
    available: true,
  },
  {
    id: "clients.create",
    label: "Creare clienti",
    description: "Creare un cliente nell’installazione.",
    module: "Clienti",
    available: true,
  },
  {
    id: "ticketing.systems.manage",
    label: "Gestire sistemi ticketing dell’organizzazione",
    description:
      "Configurare i sistemi di ticketing disponibili nell’organizzazione.",
    module: "Integrazioni",
    available: true,
  },
] as const satisfies readonly {
  id: GlobalCapabilityId;
  label: string;
  description: string;
  module: string;
  available: boolean;
}[];

export interface PersonalOverride {
  capabilityId: CapabilityId;
  effect: "allow" | "deny";
}

export interface AccessProfile {
  id: string;
  name: string;
  customName?: boolean;
  revision: number;
  capabilityIds: string[];
}

export interface EffectiveCapability {
  capabilityId: GlobalCapabilityId;
  allowed: boolean;
  reason: "administrator" | "denied" | "direct" | "profile" | "none";
  profiles: { id: string; name: string; customName?: boolean }[];
  override: PersonalOverride["effect"] | null;
}
