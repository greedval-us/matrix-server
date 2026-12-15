import type { Pool, ResultSetHeader, RowDataPacket } from 'mysql2/promise'
import type { FieldLabel, SourceMetadata } from '../../modules/search/searchSources.mts'
import { CATALOG_FIELDS } from '../../modules/workspace/resources.mjs'
import { SEARCH_FIELDS } from '../../modules/search/normalization.mjs'
import { definition, fail, idValue, invalid, writeValues, type Resource, type Values } from './resourcePolicy.mts'

type Row = Record<string, unknown> & { id: number | string }
type Parameter = string | number | null
type CatalogGuard = (change: { operation: 'create' | 'delete'; id: string | undefined }) => Promise<void>
interface LogEntry {
  module: string
  method: string
  statusCode: number
  durationMs: number
  accessKeyId?: string | null
  searchFields?: string[]
  searchHadMatches?: boolean
}

const quoted = (value: string) => `\`${value}\``
const unavailable = () => fail(14, 'Operational database is unavailable')

function rowValue(row: Row) {
  return {
    id: String(row.id),
    values: Object.fromEntries(Object.entries(row).filter(([field]) => field !== 'id').map(([field, value]) => [
      field, value == null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value),
    ])),
  }
}

export class OperationalRepository {
  private readonly pool: Pick<Pool, 'execute'>
  private readonly catalogGuard: CatalogGuard

  constructor(pool: Pick<Pool, 'execute'>, { catalogGuard = async () => {} }: { catalogGuard?: CatalogGuard } = {}) {
    this.pool = pool
    this.catalogGuard = catalogGuard
  }

  async execute<T extends RowDataPacket[] | ResultSetHeader = (Row & RowDataPacket)[]>(sql: string, parameters: Parameter[] = []) {
    try {
      const [result] = await this.pool.execute<T>(sql, parameters)
      return result
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ER_DUP_ENTRY') throw fail(6, 'Operational row already exists')
      throw unavailable()
    }
  }

  async list(resource: Resource, { limit = 100, offset = 0 } = {}) {
    const spec = definition(resource)
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000 || !Number.isSafeInteger(offset) || offset < 0) throw invalid()
    const rows = await this.execute(`SELECT ${spec.fields.map(quoted).join(', ')} FROM ${quoted(resource)} ORDER BY \`id\` LIMIT ? OFFSET ?`, [limit, offset])
    const [count] = await this.execute<(RowDataPacket & { total: string })[]>(`SELECT CAST(COUNT(*) AS CHAR) AS total FROM ${quoted(resource)}`)
    if (!count) throw unavailable()
    return { rows: rows.map(rowValue), total: String(count.total) }
  }

  async get(resource: Resource, id: string) {
    const spec = definition(resource)
    idValue(id, resource)
    const [row] = await this.execute(`SELECT ${spec.fields.map(quoted).join(', ')} FROM ${quoted(resource)} WHERE \`id\` = ?`, [id])
    if (!row) throw fail(5, 'Operational row was not found')
    return rowValue(row)
  }

  async create(resource: Resource, values: Values) {
    const entries = writeValues(resource, values, true)
    if (resource === 'data_base') await this.catalogGuard({ operation: 'create', id: values.id })
    const result = await this.execute<ResultSetHeader>(`INSERT INTO ${quoted(resource)} (${entries.map(([field]) => quoted(field)).join(', ')}) VALUES (${entries.map(() => '?').join(', ')})`, entries.map(([, value]) => value))
    // mysql2 decodes the OK packet insert-id as signed even for UNSIGNED
    // columns. Restore its unsigned representation without using Number.
    const generatedId = String(result.insertId)
    const id = /^-[1-9][0-9]*$/.test(generatedId)
      ? BigInt.asUintN(64, BigInt(generatedId)).toString() : generatedId
    return this.get(resource, values.id ?? id)
  }

  async update(resource: Resource, id: string, values: Values) {
    const entries = writeValues(resource, values, false)
    idValue(id, resource)
    await this.execute(`UPDATE ${quoted(resource)} SET ${entries.map(([field]) => `${quoted(field)} = ?`).join(', ')} WHERE \`id\` = ?`, [...entries.map(([, value]) => value), id])
    return this.get(resource, id)
  }

  async delete(resource: Resource, id: string) {
    definition(resource, true)
    idValue(id, resource)
    if (resource === 'data_base') await this.catalogGuard({ operation: 'delete', id })
    const result = await this.execute<ResultSetHeader>(`DELETE FROM ${quoted(resource)} WHERE \`id\` = ?`, [id])
    if (!result.affectedRows) throw fail(5, 'Operational row was not found')
    return { deleted: true }
  }

  async catalogRows() {
    return this.execute(`SELECT ${CATALOG_FIELDS.map(quoted).join(', ')} FROM \`data_base\` ORDER BY \`id\``)
  }

  async searchFieldLabels() {
    return this.execute<(FieldLabel & RowDataPacket)[]>('SELECT `field_key`, `label` FROM `search_field_labels`')
  }

  async searchSourceMetadata(databaseIds: readonly (string | number)[]) {
    const ids = [...new Set(databaseIds.map(id => idValue(String(id), 'data_base')))]
    if (!ids.length) return []
    return this.execute<(SourceMetadata & RowDataPacket)[]>(`SELECT \`id\`, \`name_table\`, \`name\`, \`info\` FROM \`data_base\` WHERE \`id\` IN (${ids.map(() => '?').join(', ')})`, ids)
  }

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
        await this.execute(`INSERT INTO \`access_key_logs\`
          (\`access_key_id\`, \`module\`, \`method\`, \`status_code\`, \`duration_ms\`, \`search_fields\`, \`search_had_matches\`)
          VALUES (?, ?, ?, ?, ?, ?, ?)`, [...parameters, JSON.stringify(fields), hadMatches])
      } else {
        await this.execute('INSERT INTO `access_key_logs` (`access_key_id`, `module`, `method`, `status_code`, `duration_ms`) VALUES (?, ?, ?, ?, ?)', parameters)
      }
      return
    }
    await this.execute('INSERT INTO `service_logs` (`module`, `method`, `status_code`, `duration_ms`) VALUES (?, ?, ?, ?)', [module, method, statusCode, durationMs])
  }
}
