import type {
  ImplementationDetail,
  ImplementationMessageRecord,
  ImplementationPatchCheck,
  ImplementationRepoRecord,
  ImplementationSummary,
} from "#shared/schemas/implementations";

export function patchCheckLabel(
  status: ImplementationPatchCheck["status"],
  tx: (key: string) => string,
) {
  switch (status) {
    case "passed":
      return tx("Controllo patch Git superato");
    case "failed":
      return tx("Controllo patch Git fallito");
    case "skipped":
      return tx("Controllo patch Git non eseguito");
    case "unavailable":
      return tx("Controllo patch Git non disponibile");
    case "cancelled":
      return tx("Controllo patch Git annullato");
    case "timeout":
      return tx("Tempo scaduto per il controllo patch Git");
  }
}

export function implementationDiffKey(
  repo: ImplementationRepoRecord,
  updatedAt: string | undefined,
): string {
  const stats = repo.diffStats;
  return [
    repo.repositoryId ?? "",
    repo.headCommit ?? "",
    stats?.reviewTree ?? "",
    stats?.diffDigest ?? "",
    stats?.filesChanged ?? 0,
    stats?.insertions ?? 0,
    stats?.deletions ?? 0,
    repo.hasDiffArtifact ? "1" : "0",
    updatedAt ?? "",
  ].join(":");
}

export function mergePaginatedMessages(
  older: ImplementationMessageRecord[],
  latest: ImplementationMessageRecord[],
): ImplementationMessageRecord[] {
  if (!older.length) return latest;
  const seen = new Set(latest.map((m) => m.seq));
  return [...older.filter((m) => !seen.has(m.seq)), ...latest].sort(
    (a, b) => a.seq - b.seq,
  );
}

export function implementationStatusMeta(
  state: ImplementationSummary["state"] | ImplementationDetail["state"],
  tx: (key: string) => string,
) {
  switch (state) {
    case "queued":
      return {
        status: "info" as const,
        icon: "i-lucide-clock",
        label: tx("In coda"),
      };
    case "running":
      return {
        status: "primary" as const,
        icon: "i-lucide-loader",
        label: tx("In esecuzione"),
      };
    case "paused":
      return {
        status: "warning" as const,
        icon: "i-lucide-pause",
        label: tx("In pausa"),
      };
    case "ready_for_review":
      return {
        status: "warning" as const,
        icon: "i-lucide-eye",
        label: tx("Pronta per revisione"),
      };
    case "pushing":
      return {
        status: "info" as const,
        icon: "i-lucide-upload",
        label: tx("Push in corso"),
      };
    case "pushed":
      return {
        status: "success" as const,
        icon: "i-lucide-check-circle-2",
        label: tx("Pubblicata"),
      };
    case "uncertain":
      return {
        status: "error" as const,
        icon: "i-lucide-alert-triangle",
        label: tx("Esito incerto"),
      };
    case "failed":
      return {
        status: "error" as const,
        icon: "i-lucide-x-circle",
        label: tx("Fallita"),
      };
    case "cancelled":
      return {
        status: "neutral" as const,
        icon: "i-lucide-ban",
        label: tx("Annullata"),
      };
  }
}
