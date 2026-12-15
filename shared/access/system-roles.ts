// Fixed roles. Authorization is resolved on the server for the assigned scope.
export const systemRoleCatalog = [
  {
    id: "system-installation-admin",
    name: "Amministratore di ForgIA",
    scope: "installation",
    description: "Gestisce tutta l’installazione.",
  },
  {
    id: "system-company-admin",
    name: "Amministratore dell’organizzazione",
    scope: "company",
    description: "Gestisce tutto nell’organizzazione assegnata.",
  },
  {
    id: "system-project-admin",
    name: "Amministratore di progetto",
    scope: "project",
    description: "Gestisce soltanto il progetto assegnato.",
  },
  {
    id: "system-client-manager",
    name: "Gestore cliente",
    scope: "client",
    description: "Gestisce il cliente e i suoi progetti.",
  },
  {
    id: "system-participant",
    name: "Partecipante a un progetto",
    scope: "project",
    description: "Consulta soltanto i progetti a cui partecipa.",
  },
] as const;
