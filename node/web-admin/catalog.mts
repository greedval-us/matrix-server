import { isCatalogId } from '../core/unsigned.mts'
import { rowCount } from '../infrastructure/mysql/rowCount.mts'
import type { RowDataPacket } from 'mysql2/promise'
import type { OperationalRepository } from '../infrastructure/mysql/repository.mts'
import grpc from '@grpc/grpc-js'
import { ApplicationError } from '../core/errors.mts'
import { normalizeCatalogTypeName } from '../infrastructure/mysql/catalog-types.mts'

export const CATALOG_EDIT_FIELDS = Object.freeze(['name', 'info', 'relevance_date', 'country', 'type', 'trust'])

const listFields = ['id', 'name_table', 'name', 'country', 'type']
const detailFields = ['id', 'name_table', ...CATALOG_EDIT_FIELDS]
type Repository = Pick<OperationalRepository, 'execute'>
const pageSize = 50
const column = (field: string) => `\`${field}\``
const columns = (fields: string[]) => fields.map(column).join(', ')
const invalid = () => new ApplicationError(grpc.status.INVALID_ARGUMENT, 'Invalid catalog editor request')

type CatalogRow = RowDataPacket & Record<string, string | null> & { id: string; name_table: string }

function catalogRow(row: CatalogRow, fields: string[]): import('./public/contracts.ts').CatalogRow {
  const values = Object.fromEntries(fields.map(field => [field, row[field] ?? null]))
  return { ...values, id: String(row.id), name_table: row.name_table }
}

function searchFilter(query: string) {
  if (typeof query !== 'string') throw invalid()
  const text = query.trim()
  if (!text.isWellFormed() || [...text].length > 255) throw invalid()
  if (!text) return { condition: '', parameters: [] }
  const byId = isCatalogId(text)
  const condition = ' WHERE (LOCATE(?, `name`) > 0 OR LOCATE(?, CONVERT(`name_table` USING utf8mb4)) > 0'
  return {
    condition: condition + (byId ? ' OR `id` = ?)' : ')'),
    parameters: byId ? [text, text, text] : [text, text],
  }
}

export async function catalogValues(changes: unknown, repository: Repository, { create = false } = {}) {
  if (!changes || typeof changes !== 'object' || Array.isArray(changes)) throw invalid()
  const entries: [string, string | null][] = []
  const input: [string, unknown][] = Object.entries(changes)
  if (!input.length) throw invalid()
  if (create && (!('name' in changes) || typeof changes.name !== 'string' || !changes.name.trim())) throw invalid()
  for (const [field, value] of input) {
    if (!CATALOG_EDIT_FIELDS.includes(field) && !(create && field === 'access_level')) throw invalid()
    if (value === null) { entries.push([field, null]); continue }
    if (typeof value !== 'string' || !value.isWellFormed()) throw invalid()
    if (field === 'info' ? Buffer.byteLength(value) > 65535 : [...value].length > 255) throw invalid()
    entries.push([field, value])
  }
  const type = entries.find(([field]) => field === 'type')
  if (type && type[1] !== null) {
    const name = normalizeCatalogTypeName(type[1])
    if (name === null) throw invalid()
    const [registered] = await repository.execute<(RowDataPacket & { name: string })[]>(
      'SELECT `name` FROM `catalog_types` WHERE `name` = ? AND `alias_for` IS NULL', [name],
    )
    if (!registered) throw invalid()
    type[1] = registered.name
  }
  return entries
}

export function createCatalogEditor(repository: Repository) {
  async function get(id: unknown) {
    if (!isCatalogId(id)) throw invalid()
    const [row] = await repository.execute<CatalogRow[]>(`SELECT ${columns(detailFields)} FROM \`data_base\` WHERE \`id\` = ?`, [id])
    if (!row) throw new ApplicationError(grpc.status.NOT_FOUND, 'Catalog row was not found')
    return catalogRow(row, detailFields)
  }

  return {
    async list({ query = '', page = 1 } = {}) {
      if (!Number.isSafeInteger(page) || page < 1) throw invalid()
      const offset = (page - 1) * pageSize
      if (!Number.isSafeInteger(offset)) throw invalid()
      const { condition, parameters } = searchFilter(query)
      const rows = await repository.execute<CatalogRow[]>(
        `SELECT ${columns(listFields)} FROM \`data_base\`${condition} ORDER BY \`id\` LIMIT ? OFFSET ?`,
        [...parameters, pageSize, offset],
      )
      const [count] = await repository.execute(`SELECT COUNT(\`id\`) AS total FROM \`data_base\`${condition}`, parameters)
      return { rows: rows.map(row => catalogRow(row, listFields)), total: rowCount(count), page, pageSize }
    },
    async listTypes() {
      const rows = await repository.execute<(RowDataPacket & { name: string })[]>('SELECT `name` FROM `catalog_types` WHERE `alias_for` IS NULL ORDER BY `name`')
      return rows.map(row => row.name)
    },
    async createType(value: unknown) {
      const name = normalizeCatalogTypeName(value)
      if (name === null) throw invalid()
      await repository.execute('INSERT INTO `catalog_types` (`name`) VALUES (?)', [name])
      return name
    },
    get,
    async update(id: unknown, changes: unknown) {
      if (!isCatalogId(id)) throw invalid()
      const entries = await catalogValues(changes, repository)
      const assignments = entries.map(([field]) => `${column(field)} = ?`).join(', ')
      await repository.execute(`UPDATE \`data_base\` SET ${assignments} WHERE \`id\` = ?`, [...entries.map(([, value]) => value), id])
      return get(id)
    },
  }
}
