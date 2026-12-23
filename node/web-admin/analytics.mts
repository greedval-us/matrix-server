import type { DeviceAccessRepository } from '../infrastructure/mysql/device-access.mts'

type Usage = Awaited<ReturnType<DeviceAccessRepository['analytics']>>['usage']
const dayMs = 86_400_000

export function utcDay(time: number, offset: number) {
  return new Date(time - offset * dayMs).toISOString().slice(0, 10)
}

export function periodStart(time: number, days: number) {
  return `${utcDay(time, days - 1)} 00:00:00`
}

function usageCounts({ requests = 0, successes = 0, errors = 0, cancelled = 0 } = {}) {
  return { requests, successes, errors, cancelled }
}

function usageActivity(row: Partial<Usage['daily'][number]> = {}) {
  return { ...usageCounts(row), actions: row.actions ?? 0, checks: row.checks ?? 0 }
}

function usageTimestamp(value: string | null) {
  return value ? value.replace(' ', 'T') + 'Z' : null
}

function searchOutcomes({ requests, withMatches, withoutMatches, unknown }: NonNullable<Usage['owners'][number]['search']>) {
  return { requests, withMatches, withoutMatches, unknown }
}

export function usageMetadata(usage: Usage, days: { day: string }[]) {
  const daily = new Map(usage.daily.map(row => [row.day, row]))
  return {
    successes: usage.successes, cancelled: usage.cancelled, actions: usage.actions, checks: usage.checks,
    activeOwners: usage.activeOwners, ownerCount: usage.ownerCount, lastActivity: usageTimestamp(usage.lastActivity),
    daily: days.map(({ day }) => ({ day, ...usageActivity(daily.get(day)) })),
    owners: usage.owners.map(row => {
      const { total, bound, pending, revoked } = row.keys
      return { label: row.label, keys: { total, bound, pending, revoked }, ...usageActivity(row),
        activeKeys: row.activeKeys, averageMs: row.averageMs, lastActivity: usageTimestamp(row.lastActivity),
        ...(row.search ? { search: searchOutcomes(row.search) } : {}) }
    }),
    operations: usage.operations.map(row => ({
      module: row.module, method: row.method, ...usageCounts(row), averageMs: row.averageMs,
      p95SuccessMs: row.p95SuccessMs, lastActivity: usageTimestamp(row.lastActivity), background: row.background,
    })),
    errorCodes: usage.errorCodes.map(({ code, requests }) => ({ code, requests })),
    ...(usage.search ? { search: {
      ...searchOutcomes(usage.search), knownFields: usage.search.knownFields,
      averageMs: usage.search.averageMs, p95SuccessMs: usage.search.p95SuccessMs,
      fields: usage.search.fields.map(({ field, requests }) => ({ field, requests })),
    } } : {}),
  }
}
