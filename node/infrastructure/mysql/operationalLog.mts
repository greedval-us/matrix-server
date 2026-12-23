import type { ResultSetHeader } from 'mysql2/promise'
import type { LogEntry } from '../../core/audit.mts'
import { SEARCH_FIELDS } from '../../modules/search/normalization.mts'
import { idValue, invalid } from '../../modules/workspace/resourcePolicy.mts'
import type { Execute } from './operationalSql.mts'

export class OperationalLog {
  private readonly execute: Execute
  constructor(execute: Execute) { this.execute = execute }

  async appendLog({ module, method, statusCode, durationMs, accessKeyId, searchFields, searchHadMatches }: LogEntry) {
    if (![module, method].every(value => typeof value === 'string' && /^[A-Za-z0-9_.\/]{1,128}$/.test(value))
      || !Number.isInteger(statusCode) || statusCode < 0 || statusCode > 16
      || !Number.isSafeInteger(durationMs) || durationMs < 0 || durationMs > 4294967295) throw invalid()
    if (accessKeyId != null) {
      const keyId = idValue(accessKeyId, 'access_key_logs')
      const parameters = [keyId, module, method, statusCode, durationMs]
      const fields = module === 'search' && method === 'StreamSearch' && Array.isArray(searchFields)
        ? SEARCH_FIELDS.filter(field => searchFields.includes(field)) : []
      if (fields.length) {
        const hadMatches = statusCode === 0 && typeof searchHadMatches === 'boolean' ? Number(searchHadMatches) : null
        await this.execute<ResultSetHeader>(`INSERT INTO \`access_key_logs\`
          (\`access_key_id\`, \`module\`, \`method\`, \`status_code\`, \`duration_ms\`, \`search_fields\`, \`search_had_matches\`)
          VALUES (?, ?, ?, ?, ?, ?, ?)`, [...parameters, JSON.stringify(fields), hadMatches])
      } else {
        await this.execute<ResultSetHeader>('INSERT INTO `access_key_logs` (`access_key_id`, `module`, `method`, `status_code`, `duration_ms`) VALUES (?, ?, ?, ?, ?)', parameters)
      }
      return
    }
    await this.execute<ResultSetHeader>('INSERT INTO `service_logs` (`module`, `method`, `status_code`, `duration_ms`) VALUES (?, ?, ?, ?)', [module, method, statusCode, durationMs])
  }
}
