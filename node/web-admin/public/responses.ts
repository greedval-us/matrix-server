import type { Analytics, CatalogRow, Guard, ImportResult, Page } from './contracts.ts';

const text = (value: unknown): value is string => typeof value === 'string';
const flag = (value: unknown): value is boolean => typeof value === 'boolean';
const number = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const timestamp = (value: unknown) => value === null || text(value);
const duration = (value: unknown) => value === null || number(value);

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function array<T>(item: Guard<T>): Guard<T[]> {
  return (value): value is T[] => Array.isArray(value) && value.every(item);
}

function shape<T extends object>(fields: { [K in keyof T]-?: Guard<T[K]> }): Guard<T> {
  return (value): value is T => {
    if (!record(value)) return false;
    for (const key in fields) if (!fields[key](value[key])) return false;
    return true;
  };
}

function page<T>(row: Guard<T>): Guard<Page<T>> {
  return shape({ rows: array(row), total: number, page: number, pageSize: number });
}

const catalogRow = (value: unknown): value is CatalogRow => record(value) &&
  text(value.id) && text(value.name_table) && Object.values(value).every(field => field === null || text(field));
const label = shape({ field_key: text, label: text });
const counts = { requests: number, successes: number, errors: number, cancelled: number };
const activity = { ...counts, actions: number, checks: number };
const outcomes = { requests: number, withMatches: number, withoutMatches: number, unknown: number };
const timing = { averageMs: duration, p95SuccessMs: duration };
const search = shape(outcomes);
const metrics = shape({ ...outcomes, ...timing, knownFields: number, fields: array(shape({ field: text, requests: number })) });
const analytics: Guard<Analytics> = shape({
  totals: shape({ requests: number, errors: number, averageMs: duration, activeKeys: number }),
  topKeys: array(shape({ id: text, label: text, requests: number, errors: number })),
  usage: shape<Analytics['usage']>({
    actions: number, checks: number, cancelled: number, successes: number,
    activeOwners: number, ownerCount: number, lastActivity: timestamp,
    owners: array(shape<Analytics['usage']['owners'][number]>({
      ...activity, label: text, lastActivity: timestamp, averageMs: duration,
      keys: shape({ total: number, bound: number, pending: number, revoked: number }),
      search: value => value === undefined || search(value),
    })),
    operations: array(shape({
      ...counts, ...timing, module: text, method: text, background: flag, lastActivity: timestamp,
    })),
    daily: array(shape({ ...activity, day: text })),
    errorCodes: array(shape({ code: number, requests: number })),
    search: value => value === undefined || metrics(value),
  }),
});

export const responses = {
  empty: (value: unknown): value is void => value === undefined,
  error: shape({ error: text }),
  session: shape({ authenticated: flag }),
  keys: shape({ keys: array(shape({
    id: text, label: text, created_at: text, activated_at: timestamp, revoked_at: timestamp,
  })) }),
  logs: shape({
    logs: array(shape({
      id: text, access_key_id: text, label: text, method: text, module: text,
      duration_ms: number, status_code: number, created_at: text,
    })),
    nextCursor: (value: unknown) => value === null || text(value),
  }),
  issued: shape({ id: text, label: text, apiKey: text }),
  renamed: shape({ id: text, label: text }),
  revoked: shape({ revoked: flag }),
  catalogPage: page(catalogRow),
  catalogRow: shape({ row: catalogRow }),
  types: shape({ types: array(text) }),
  type: shape({ type: text }),
  importResult: shape<ImportResult>({ row: catalogRow, rows: number, files: number, newFields: number }),
  labels: page(label),
  label: shape({ row: label }),
  analytics,
};
