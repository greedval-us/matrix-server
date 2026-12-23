import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise'
import { definition, fail, idValue, invalid, writeValues, type Resource, type Values } from '../../modules/workspace/resourcePolicy.mts'
import { quoted, unavailable, type Row, type Execute } from './operationalSql.mts'

export type CatalogGuard = (change: { operation: 'create' | 'delete'; id: string | undefined }) => Promise<string | void>

function rowValue(row: Row) {
  return {
    id: String(row.id),
    values: Object.fromEntries(Object.entries(row).filter(([field]) => field !== 'id').map(([field, value]) => [
      field, value == null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value),
    ])),
  }
}

export class WorkspaceRows {
  private readonly execute: Execute
  private readonly catalogGuard: CatalogGuard

  constructor(execute: Execute, catalogGuard: CatalogGuard) {
    this.execute = execute
    this.catalogGuard = catalogGuard
  }

  async list(resource: string, { limit = 100, offset = 0 }: { limit?: unknown; offset?: unknown } = {}) {
    const spec = definition(resource)
    if (typeof limit !== 'number' || typeof offset !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > 1000 || !Number.isSafeInteger(offset) || offset < 0) throw invalid()
    const rows = await this.execute(`SELECT ${spec.fields.map(quoted).join(', ')} FROM ${quoted(resource)} ORDER BY \`id\` LIMIT ? OFFSET ?`, [limit, offset])
    const [count] = await this.execute<(RowDataPacket & { total: string })[]>(`SELECT CAST(COUNT(*) AS CHAR) AS total FROM ${quoted(resource)}`)
    if (!count) throw unavailable()
    return { rows: rows.map(rowValue), total: String(count.total) }
  }

  async get(resource: Resource, input: unknown) {
    const spec = definition(resource)
    const id = idValue(input, resource)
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
}
