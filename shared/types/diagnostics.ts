export interface DiagnosticEntry {
  id: string;
  createdAt: string;
  source: "server" | "interview";
  referenceId: string | null;
  event: string;
  details: Record<string, unknown>;
}

export interface DiagnosticsPage {
  items: DiagnosticEntry[];
  page: number;
  pageSize: number;
  total: number;
  hasMore: boolean;
}
