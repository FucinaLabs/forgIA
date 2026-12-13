export const ticketingServices = {
  jira: { name: "Jira Cloud", logo: "/brand/providers/jira.svg" },
  github: { name: "GitHub", logo: "/brand/providers/github.svg" },
  redmine: { name: "Redmine", logo: "/brand/providers/redmine.ico" },
  gitlab: { name: "GitLab", logo: "/brand/providers/gitlab.svg" },
} as const;
// Source labels are translated by the UI; provider IDs and product names are stable.
export const ticketingLabels = {
  jira: {
    connect: "Collega Jira Cloud",
    url: "URL Jira Cloud",
    project: "Progetto Jira",
    search: "Cerca progetto Jira",
    select: "Seleziona progetto Jira",
    open: "Apri in Jira",
  },
  redmine: {
    connect: "Collega Redmine",
    url: "URL Redmine",
    project: "Progetto Redmine",
    search: "Cerca progetto Redmine",
    select: "Seleziona progetto Redmine",
    open: "Apri in Redmine",
  },
  gitlab: {
    connect: "Collega GitLab",
    url: "URL GitLab",
    project: "Progetto GitLab",
    search: "Cerca progetto GitLab",
    select: "Seleziona progetto GitLab",
    open: "Apri in GitLab",
  },
  github: {
    connect: "Collega GitHub",
    url: "URL GitHub",
    project: "Repository GitHub",
    search: "Cerca repository GitHub",
    select: "Seleziona repository GitHub",
    open: "Apri in GitHub",
  },
} as const;
export type TicketingProviderId = keyof typeof ticketingServices;
