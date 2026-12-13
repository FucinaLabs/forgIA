export const clientCapabilityIds = [
  "client.update",
  "client.delete",
  "client.restore",
  "client.purge",
  "client.projects.create",
  "client.permissions.manage",
] as const;

export type ClientCapabilityId = (typeof clientCapabilityIds)[number];

export const clientCapabilityCatalog = [
  {
    id: "client.update",
    label: "Modificare dati del cliente",
    description: "Aggiornare nome, descrizione e logo del cliente.",
    available: true,
  },
  {
    id: "client.delete",
    label: "Spostare il cliente nel cestino",
    description:
      "Rimuovere il cliente dalla lista attiva, se non ha progetti associati.",
    available: true,
  },
  {
    id: "client.restore",
    label: "Ripristinare il cliente",
    description: "Riportare un cliente dal cestino alla lista attiva.",
    available: true,
  },
  {
    id: "client.purge",
    label: "Eliminare definitivamente il cliente",
    description:
      "Cancellare un cliente nel cestino, se non ha progetti associati.",
    available: true,
  },
  {
    id: "client.projects.create",
    label: "Creare progetti",
    description: "Creare nuovi progetti per questo cliente.",
    available: true,
  },
  {
    id: "client.permissions.manage",
    label: "Gestire permessi del cliente",
    description:
      "Assegnare o revocare i permessi delle altre persone sul cliente.",
    available: true,
  },
] as const satisfies readonly {
  id: ClientCapabilityId;
  label: string;
  description: string;
  available: boolean;
}[];
