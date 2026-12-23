export interface RequestOptions {
  method?: 'GET' | 'POST' | 'DELETE';
  data?: unknown;
  signal?: AbortSignal;
  importId?: string;
}

export type Guard<T> = (value: unknown) => value is T;

export interface Requests {
  authenticatedRequest<T>(check: Guard<T>, url: string, options?: RequestOptions): Promise<T>;
  sessionSignal(): AbortSignal;
}

export interface AccessKey {
  id: string;
  label: string;
  created_at: string;
  activated_at: string | null;
  revoked_at: string | null;
}

export interface LogEntry {
  id: string;
  access_key_id: string;
  label: string;
  method: string;
  module: string;
  duration_ms: number;
  status_code: number;
  created_at: string;
}

export interface Page<T> {
  rows: T[];
  total: number;
  page: number;
  pageSize: number;
}
export interface FieldLabel { field_key: string; label: string }
export interface CatalogRow extends Record<string, string | null> { id: string; name_table: string }
export interface ImportResult { row: CatalogRow; rows: number; files: number; newFields: number }

interface Counts { requests: number; successes: number; errors: number; cancelled: number }
interface Activity extends Counts { actions: number; checks: number }
interface Timing { averageMs: number | null; p95SuccessMs: number | null }
interface Outcomes { requests: number; withMatches: number; withoutMatches: number; unknown: number }
interface KeyCounts { total: number; bound: number; pending: number; revoked: number }
export interface SearchMetrics extends Outcomes, Timing {
  knownFields: number;
  fields: { field: string; requests: number }[];
}
interface Owner extends Activity {
  label: string;
  keys: KeyCounts;
  lastActivity: string | null;
  averageMs: number | null;
  search?: Outcomes;
}
interface Operation extends Counts, Timing {
  module: string;
  method: string;
  background: boolean;
  lastActivity: string | null;
}
export interface Usage {
  actions: number;
  checks: number;
  cancelled: number;
  successes: number;
  activeOwners: number;
  ownerCount: number;
  lastActivity: string | null;
  owners: Owner[];
  operations: Operation[];
  daily: (Activity & { day: string })[];
  errorCodes: { code: number; requests: number }[];
  search?: SearchMetrics;
}
export interface Analytics {
  totals: { requests: number; errors: number; averageMs: number | null; activeKeys: number };
  topKeys: { id: string; label: string; requests: number; errors: number }[];
  usage: Usage;
}
export interface Snapshot { stats: Analytics; filters: Record<string, string> }
export type ExportMetrics = Partial<Activity & Timing & {
  lastActivity: string | null;
  keys: KeyCounts;
  activeOwners: number;
  search: Outcomes & { knownFields?: number };
}>;
