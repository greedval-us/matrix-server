import { unavailable } from './access-policy.mts'

type Numeric = number | string
type Counts = { requests: Numeric; errors: Numeric }
type Outcomes = Counts & { successes: Numeric; cancelled: Numeric }
type Activity = Outcomes & { checks: Numeric }
type Keys = { total: Numeric; bound: Numeric; pending: Numeric; revoked: Numeric }
type Searches = { searchRequests: Numeric; withMatches: Numeric; withoutMatches: Numeric }
type Timed = { averageMs: Numeric; lastActivity: string | null }
type SearchRow = Searches & {
  knownFields: Numeric
  averageMs: Numeric | null
  p95SuccessMs: Numeric | null
} & ({ field: null } | { field: string; fieldRequests: Numeric })

export interface AnalyticsRows {
  keys: (Keys & { ownerCount: Numeric }) | undefined
  totals: (Activity & Timed & { activeOwners: Numeric; activeKeys: Numeric }) | undefined
  daily: (Activity & { day: string })[]
  topKeys: (Counts & { id: string; label: string })[]
  owners: (Activity & Timed & Keys & Searches & { label: string; activeKeys: Numeric })[]
  operations: (Outcomes & Timed & { module: string; method: string; p95SuccessMs: Numeric | null })[]
  errorCodes: { code: Numeric; requests: Numeric }[]
  search: SearchRow[]
}

function logMetrics({ requests, errors }: Counts) {
  return { requests: Number(requests), errors: Number(errors) }
}

function keyMetrics({ total, bound, pending, revoked }: Keys) {
  return { total: Number(total), bound: Number(bound), pending: Number(pending), revoked: Number(revoked) }
}

function outcomes(row: Outcomes) {
  return { ...logMetrics(row), successes: Number(row.successes), cancelled: Number(row.cancelled) }
}

function activity(row: Activity) {
  const counts = outcomes(row)
  const checks = Number(row.checks)
  return { ...counts, actions: counts.requests - checks, checks }
}

function searchMetrics(row: Searches) {
  const requests = Number(row.searchRequests)
  const withMatches = Number(row.withMatches)
  const withoutMatches = Number(row.withoutMatches)
  return { requests, withMatches, withoutMatches, unknown: requests - withMatches - withoutMatches }
}

function searchUsage(rows: SearchRow[]) {
  const [summary] = rows
  if (!summary) throw unavailable()
  return {
    ...searchMetrics(summary), knownFields: Number(summary.knownFields),
    averageMs: summary.averageMs === null ? null : Number(summary.averageMs),
    p95SuccessMs: summary.p95SuccessMs === null ? null : Number(summary.p95SuccessMs),
    fields: rows.filter(row => row.field !== null).map(row => ({ field: row.field, requests: Number(row.fieldRequests) })),
  }
}

export function accessMetrics({ keys, totals, daily, topKeys, owners, operations, errorCodes, search }: AnalyticsRows) {
  if (!keys || !totals) throw unavailable()
  return {
    keys: keyMetrics(keys),
    totals: { ...logMetrics(totals), activeKeys: Number(totals.activeKeys), averageMs: Number(totals.averageMs) },
    daily: daily.map(row => ({ day: row.day, ...logMetrics(row) })),
    topKeys: topKeys.map(row => ({ id: String(row.id), label: row.label, ...logMetrics(row) })),
    usage: {
      successes: Number(totals.successes), cancelled: Number(totals.cancelled),
      actions: Number(totals.requests) - Number(totals.checks), checks: Number(totals.checks),
      activeOwners: Number(totals.activeOwners), ownerCount: Number(keys.ownerCount), lastActivity: totals.lastActivity,
      daily: daily.map(row => ({ day: row.day, ...activity(row) })),
      owners: owners.map(row => ({
        label: row.label, keys: keyMetrics(row), ...activity(row), activeKeys: Number(row.activeKeys),
        averageMs: Number(row.averageMs), lastActivity: row.lastActivity, search: searchMetrics(row),
      })),
      operations: operations.map(row => ({
        module: row.module, method: row.method, ...outcomes(row), averageMs: Number(row.averageMs),
        p95SuccessMs: row.p95SuccessMs === null ? null : Number(row.p95SuccessMs), lastActivity: row.lastActivity,
        background: (row.module === 'search' && row.method === 'GetIndexStatus') ||
          (row.module === 'records' && row.method === 'GetCapabilities'),
      })),
      errorCodes: errorCodes.map(row => ({ code: Number(row.code), requests: Number(row.requests) })),
      search: searchUsage(search),
    },
  }
}
