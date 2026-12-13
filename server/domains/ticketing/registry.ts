import type { TicketingProvider } from "./provider";
import { githubProvider } from "./providers/github";
import { gitlabProvider } from "./providers/gitlab";
import { redmineProvider } from "./providers/redmine";
import { jiraProvider } from "./providers/jira";
import { fail } from "../../lib/security";
const providers: ReadonlyMap<string, TicketingProvider> = new Map<
  string,
  TicketingProvider
>([
  [jiraProvider.id, jiraProvider],
  [githubProvider.id, githubProvider],
  [gitlabProvider.id, gitlabProvider],
  [redmineProvider.id, redmineProvider],
]);
export function ticketingProvider(id: string): TicketingProvider {
  const provider = providers.get(id);
  if (!provider) fail(400, "Sistema di ticketing non disponibile.");
  return provider;
}
