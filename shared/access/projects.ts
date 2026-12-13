export const projectCapabilityIds = [
  "project.update",
  "project.ticketing.manage",
  "project.repositories.manage",
  "project.participants.manage",
  "project.permissions.manage",
  "project.archive",
  "project.reactivate",
  "project.delete",
  "project.restore",
  "project.purge",
  "project.transfer",
] as const;
export type ProjectCapabilityId = (typeof projectCapabilityIds)[number];
export const projectCapabilityCatalog = [
  {
    id: "project.ticketing.manage",
    label: "Gestire collegamenti ticketing",
    description: "Associare o scollegare progetti dei sistemi di ticketing.",
  },
  {
    id: "project.repositories.manage",
    label: "Collegare repository Git",
    description: "Collegare, aggiornare e scollegare repository del progetto.",
  },
  {
    id: "project.update",
    label: "Modificare dati del progetto",
    description: "Aggiornare nome, descrizione e logo del progetto.",
  },
  {
    id: "project.participants.manage",
    label: "Gestire partecipanti",
    description: "Aggiungere o rimuovere persone dal progetto.",
  },
  {
    id: "project.permissions.manage",
    label: "Gestire permessi del progetto",
    description:
      "Assegnare ruoli ed eccezioni alle altre persone nel progetto.",
  },
  {
    id: "project.archive",
    label: "Archiviare il progetto",
    description: "Sospendere un progetto attivo senza cancellarlo.",
  },
  {
    id: "project.reactivate",
    label: "Riattivare il progetto",
    description: "Riportare un progetto archiviato allo stato attivo.",
  },
  {
    id: "project.delete",
    label: "Spostare il progetto nel cestino",
    description: "Rimuovere il progetto dalla lista attiva.",
  },
  {
    id: "project.restore",
    label: "Ripristinare il progetto",
    description: "Riportare un progetto dal cestino alla lista attiva.",
  },
  {
    id: "project.purge",
    label: "Eliminare definitivamente il progetto",
    description: "Cancellare i dati interni di un progetto nel cestino.",
  },
  {
    id: "project.transfer",
    label: "Trasferire il progetto",
    description: "Spostare il progetto a un altro cliente accessibile.",
  },
] as const satisfies readonly {
  id: ProjectCapabilityId;
  label: string;
  description: string;
}[];
export interface ProjectProfile {
  id: string;
  name: string;
  customName?: boolean;
  revision: number;
  capabilityIds: ProjectCapabilityId[];
}
export interface ProjectOverride {
  capabilityId: ProjectCapabilityId;
  effect: "allow" | "deny";
}
