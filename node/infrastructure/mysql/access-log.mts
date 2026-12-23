import type { AccessQuery } from './device-access.mts'
import { invalid, logResultCondition, validateId } from './access-policy.mts'

export interface LogFilters {
  id?: string | undefined
  from?: string | undefined
  method?: string | undefined
  result?: string | undefined
  before?: string | undefined
  limit?: number
}
interface LogRow {
  id: string
  access_key_id: string
  module: string
  method: string
  status_code: number
  duration_ms: number
  created_at: string
}

export class AccessLogReader {
  private readonly execute: AccessQuery
  constructor(execute: AccessQuery) { this.execute = execute }

  async logs(id: string) {
    return await this.execute<LogRow>('SELECT `id`, `access_key_id`, `module`, `method`, `status_code`, `duration_ms`, `created_at` FROM `access_key_logs` WHERE `access_key_id` = ? ORDER BY `id` DESC LIMIT 1000', [validateId(id)])
  }

  async logPage({ id, from, method, result, before, limit = 100 }: LogFilters = {}) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw invalid()
    const conditions = []
    const parameters = []
    if (id != null) {
      conditions.push('l.`access_key_id` = CAST(? AS UNSIGNED)')
      parameters.push(validateId(id))
    }
    if (from != null) {
      conditions.push('l.`created_at` >= ?')
      parameters.push(from)
    }
    if (method != null) {
      conditions.push('l.`method` = ?')
      parameters.push(method)
    }
    if (result != null) conditions.push(logResultCondition(result))
    if (before != null) {
      conditions.push('l.`id` < CAST(? AS UNSIGNED)')
      parameters.push(validateId(before))
    }
    const where = conditions.length ? 'WHERE ' + conditions.join(' AND ') : ''
    const rows = await this.execute<LogRow & { label: string }>(`
      SELECT l.\`id\`, l.\`access_key_id\`, k.\`label\`, l.\`module\`, l.\`method\`, l.\`status_code\`, l.\`duration_ms\`, l.\`created_at\`
      FROM \`access_key_logs\` l INNER JOIN \`access_keys\` k ON k.\`id\` = l.\`access_key_id\`
      ${where}
      ORDER BY l.\`id\` DESC LIMIT ?`, [...parameters, limit + 1])
    const logs = rows.slice(0, limit)
    const last = logs.at(-1)
    return { logs, nextCursor: rows.length > limit && last ? String(last.id) : null }
  }
}
