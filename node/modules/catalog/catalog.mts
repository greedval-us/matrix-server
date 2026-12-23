import { isRecord } from '../../core/values.mts'
import { readFile } from 'node:fs/promises'

const SEARCH_DATABASE_FIELDS = Object.freeze([
  'name_table', 'name', 'info', 'type', 'country', 'count', 'relevance_date', 'trust',
] as const)

const DATABASE_LIST_FIELDS = Object.freeze([
  'name_table', 'name', 'info', 'country', 'access_level', 'count', 'search_mail',
  'search_fio', 'search_number', 'search_telegram', 'search_passport', 'search_snils',
  'search_inn', 'search_imei', 'search_imsi', 'search_facebook', 'search_vk',
  'search_grz', 'search_vin', 'type', 'trust', 'updated_at', 'created_at',
  'relevance_date',
] as const)

export type CatalogRow = Record<string, unknown> & { id: string | number }

function hasFields<T extends string>(row: Partial<Record<T, string>>, fields: readonly T[]): row is Record<T, string> {
  return fields.every(field => typeof row[field] === 'string')
}

function isCatalogRow(row: unknown): row is CatalogRow {
  return isRecord(row) && (typeof row.id === 'number' || typeof row.id === 'string')
}

function stringRecord<const T extends string>(source: CatalogRow, fields: readonly T[]) {
  const result: Partial<Record<T, string>> = {}
  for (const field of fields) result[field] = String(source[field] ?? '')
  if (!hasFields(result, fields)) throw new Error('Incomplete database metadata')
  return result
}

export async function readDatabaseCatalog(path: string) {
  let document: unknown
  try {
    document = JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    throw new Error(`Database catalog is unavailable: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!isRecord(document) || !Array.isArray(document.databases) || !document.databases.every(isCatalogRow)) {
    throw new Error('Database catalog has an invalid format')
  }

  return formatDatabaseCatalog(document.databases)
}

export function formatDatabaseCatalog(rows: readonly CatalogRow[]) {
  const databases = rows.map((database) => ({
    id: Number.parseInt(String(database.id), 10),
    search: stringRecord(database, SEARCH_DATABASE_FIELDS),
    list: stringRecord(database, DATABASE_LIST_FIELDS),
  }))
  if (databases.some((database) => !Number.isSafeInteger(database.id) || database.id <= 0)) {
    throw new Error('Database catalog contains an invalid database id')
  }

  return {
    databases,
    byId: new Map(databases.map((database) => [database.id, database])),
  }
}
