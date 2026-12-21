import { implementationErrorMessage } from "../../shared/schemas/implementations";
import type {
  ImplementationDetail,
  ImplementationCheckpointRecord,
  ImplementationPatchCheck,
  ImplementationRepoRecord,
  ImplementationSummary,
} from "#shared/schemas/implementations";

export function implementationQueueLabel(
  position: number,
  tx: (key: string, params: Record<string, number>) => string,
) {
  return tx("Posizione indicativa {position}", { position });
}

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

export function mergeTimelinePage<T extends { seq: number }>(
  older: T[],
  latest: T[],
): T[] {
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

type Translate = (key: string) => string;

export function timelineLabel(code: string, tx: Translate) {
  switch (code) {
    case "prepare":
      return tx("Preparazione");
    case "supervisor":
      return tx("Supervisore");
    case "planner":
      return tx("Pianificatore");
    case "coder":
      return tx("Sviluppatore");
    case "reviewer":
      return tx("Revisore");
    case "verify":
      return tx("Verifica");
    case "snapshot":
      return tx("Salvataggio versione");
    case "user":
      return tx("Utente");
    case "system":
      return tx("Sistema");
    case "awaiting_user":
      return tx("In attesa dell’utente");
    case "push":
      return tx("Pubblicazione");
    case "done":
      return tx("Fine");
    case "brief":
      return tx("Richiesta iniziale");
    case "followup":
      return tx("Follow-up");
    case "plan":
      return tx("Piano");
    case "task":
      return tx("Incarico");
    case "implementation":
      return tx("Implementazione");
    case "review":
      return tx("Revisione");
    case "correction_request":
      return tx("Richiesta di correzioni");
    case "summary":
      return tx("Riepilogo");
    case "error":
      return tx("Errore");
    case "status":
      return tx("Stato");

    default:
      return tx("Attività");
  }
}

export function checkpointMeta(
  cp: ImplementationCheckpointRecord,
  active: boolean,
  tx: Translate,
) {
  switch (cp.status) {
    case "started":
      return {
        status: "info",
        icon: "i-lucide-play",
        label: active ? tx("In corso") : tx("Avviata"),
      } as const;
    case "completed":
      return {
        status: "success",
        icon: "i-lucide-circle-check",
        label: tx("Completata"),
      } as const;
    case "failed":
      return {
        status: "error",
        icon: "i-lucide-circle-x",
        label: tx("Fallita"),
      } as const;
    case "aborted":
      return {
        status: "warning",
        icon: "i-lucide-circle-slash",
        label:
          cp.phase === "verify" && cp.summary === "Controllo Git disattivato."
            ? tx("Disattivato")
            : tx("Annullata"),
      } as const;
  }
}

export function checkpointSummary(
  cp: ImplementationCheckpointRecord,
  tx: Translate,
) {
  if (cp.status === "started") return "";
  if (cp.phase === "reviewer" && cp.status === "completed") {
    if (cp.payload.verdict === "approved") return tx("Revisione approvata.");
    if (cp.payload.verdict === "changes_requested")
      return tx("Correzioni richieste.");
  }
  if (cp.status === "failed" && cp.payload.errorCode)
    return tx(implementationErrorMessage(cp.payload.errorCode));
  const clone =
    /^Workspace clonato per (\d+) repository sul branch (.+)\.$/.exec(
      cp.summary,
    );
  if (clone)
    return (
      tx("Repository clonati") +
      ": " +
      clone[1] +
      " · " +
      tx("Branch") +
      " " +
      clone[2]
    );
  switch (cp.summary) {
    case "Piano tecnico aggiornato.":
      return tx("Piano tecnico aggiornato.");
    case "Modifiche implementate e diff aggiornato.":
      return tx("Modifiche implementate e diff aggiornato.");
    case "Controllo Git superato.":
      return tx("Controllo Git superato.");
    case "Controllo Git non superato.":
      return tx("Controllo Git non superato.");
    case "Controllo Git disattivato.":
      return tx("Controllo Git disattivato.");
    case "Implementazione pronta per revisione umana e conferma push.":
      return tx("Implementazione pronta per revisione umana e conferma push.");
    case "Albero della patch associato al commit di pubblicazione.":
      return tx("Albero della patch associato al commit di pubblicazione.");
    default:
      return cp.summary;
  }
}

// Numeric inputs emit numbers on edit, strings on initialization and "" on clear.
export function parseImplementationLimit(
  raw: string | number,
  min: number,
  max: number,
) {
  if (typeof raw === "string" && !raw.trim()) return undefined;
  const value = Number(raw);
  return Number.isInteger(value) && value >= min && value <= max
    ? value
    : "invalid";
}
