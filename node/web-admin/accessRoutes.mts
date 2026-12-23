import { isPositiveId } from '../core/unsigned.mts'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AccessKey, LogEntry } from './public/contracts.ts'
import type { DeviceAccessRepository } from '../infrastructure/mysql/device-access.mts'
import { HttpError, invalidBody, invalidFilter, json, readJson, normalizeLabel, readLabel, readFilters } from './http.mts'
import { periodStart, utcDay, usageMetadata } from './analytics.mts'

type Statistics = Awaited<ReturnType<DeviceAccessRepository['analytics']>>
type AdminStatistics = Omit<Statistics, 'usage'> & Partial<Pick<Statistics, 'usage'>>

export interface AdminRepository extends Pick<DeviceAccessRepository, 'logPage' | 'issue' | 'rename' | 'revoke'> {
  analytics(from: string, owner?: string, result?: string): Promise<AdminStatistics>
  list(): Promise<AccessKey[]>
}

const allowedPeriods = new Set(['1', '7', '30'])
const logResults = new Set(['success', 'error', 'cancelled'])

function keyMetadata({ id, label, created_at, activated_at, revoked_at }: AccessKey) {
  return { id: String(id), label, created_at, activated_at, revoked_at }
}

function logMetadata({ id, access_key_id, label, module, method, status_code, duration_ms, created_at }: LogEntry) {
  return { id: String(id), access_key_id: String(access_key_id), label, module, method, status_code, duration_ms, created_at }
}

export function createAccessRoutes(repository: AdminRepository, now: () => number) {
  async function analytics(response: ServerResponse, query: string) {
    const { days = '7', owner, result } = readFilters(query, ['days', 'owner', 'result'])
    if (!allowedPeriods.has(days)) throw invalidFilter()
    if (owner !== undefined && normalizeLabel(owner) !== owner) throw invalidFilter()
    if (result !== undefined && result !== 'all' && !logResults.has(result)) throw invalidFilter()
    const dayCount = Number(days)
    const time = now()
    const from = periodStart(time, dayCount)
    const { keys, totals, daily, topKeys, usage } = result === undefined
      ? await repository.analytics(from, owner) : await repository.analytics(from, owner, result)
    const { total, bound, pending, revoked } = keys
    const { requests, errors, activeKeys, averageMs } = totals
    const byDay = new Map(daily.map(row => [row.day, row]))
    const daysInPeriod = Array.from({ length: dayCount }, (_, index) => {
      const day = utcDay(time, dayCount - index - 1)
      const { requests = 0, errors = 0 } = byDay.get(day) ?? {}
      return { day, requests, errors }
    })
    return json(response, 200, {
      keys: { total, bound, pending, revoked },
      totals: { requests, errors, activeKeys, averageMs },
      daily: daysInPeriod,
      topKeys: topKeys.map(({ id, label, requests, errors }) => ({ id: String(id), label, requests, errors })),
      ...(usage ? { usage: usageMetadata(usage, daysInPeriod) } : {}),
    })
  }

  async function logPage(response: ServerResponse, query: string, id?: string) {
    const { days = '0', method, result, before } = readFilters(query, ['days', 'method', 'result', 'before'])
    if (days !== '0' && !allowedPeriods.has(days)) throw invalidFilter()
    if (method !== undefined && !/^[A-Za-z0-9_./]{1,128}$/.test(method)) throw invalidFilter()
    if (result !== undefined && !logResults.has(result)) throw invalidFilter()
    if (before !== undefined && !isPositiveId(before)) throw invalidFilter()
    const from = days === '0' ? undefined : periodStart(now(), Number(days))
    const page = await repository.logPage({ id, from, method, result, before })
    return json(response, 200, { logs: page.logs.map(logMetadata), nextCursor: page.nextCursor })
  }

  return async function handleAccess(request: IncomingMessage, response: ServerResponse, path: string, query: string) {
    const { method } = request
    if (path === '/api/analytics' || path === '/api/logs') {
      if (method !== 'GET') throw new HttpError(405, 'Метод запроса недоступен.')
      return path === '/api/analytics' ? await analytics(response, query) : await logPage(response, query)
    }
    if (path === '/api/keys' && method === 'GET') {
      return json(response, 200, { keys: (await repository.list()).map(keyMetadata) })
    }
    if (path === '/api/keys' && method === 'POST') {
      const { id, label: savedLabel, apiKey } = await repository.issue(await readLabel(request))
      return json(response, 201, { id: String(id), label: savedLabel, apiKey })
    }
    const match = /^\/api\/keys\/([1-9][0-9]{0,19})\/(logs|rename|revoke)$/.exec(path)
    if (!match) throw new HttpError(404, 'Страница не найдена.')
    const [, id = '', operation] = match
    if (!isPositiveId(id)) throw invalidBody()
    if (operation === 'logs' && method === 'GET') return await logPage(response, query, id)
    if (operation === 'rename' && method === 'POST') {
      const updated = await repository.rename(id, await readLabel(request))
      if (!updated) throw new HttpError(404, 'Ключ не найден.')
      return json(response, 200, { id, label: updated.label })
    }
    if (operation === 'revoke' && method === 'POST') {
      await readJson(request)
      const { revoked } = await repository.revoke(id)
      return json(response, 200, { id, revoked })
    }
    throw new HttpError(405, 'Метод запроса недоступен.')
  }
}
