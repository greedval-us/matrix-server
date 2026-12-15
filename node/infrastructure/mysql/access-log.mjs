import { invalid, logResultCondition, validateId } from './access-policy.mjs'

export class AccessLogReader {
  constructor(execute) { this.execute = execute }

  async logs(id) {
    return await this.execute('SELECT `id`, `access_key_id`, `module`, `method`, `status_code`, `duration_ms`, `created_at` FROM `access_key_logs` WHERE `access_key_id` = ? ORDER BY `id` DESC LIMIT 1000', [validateId(id)])
  }

  async logPage({ id, from, method, result, before, limit = 100 } = {}) {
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
    const rows = await this.execute(`
      SELECT l.\`id\`, l.\`access_key_id\`, k.\`label\`, l.\`module\`, l.\`method\`, l.\`status_code\`, l.\`duration_ms\`, l.\`created_at\`
      FROM \`access_key_logs\` l INNER JOIN \`access_keys\` k ON k.\`id\` = l.\`access_key_id\`
      ${where}
      ORDER BY l.\`id\` DESC LIMIT ?`, [...parameters, limit + 1])
    const logs = rows.slice(0, limit)
    return { logs, nextCursor: rows.length > limit ? String(logs.at(-1).id) : null }
  }
}
