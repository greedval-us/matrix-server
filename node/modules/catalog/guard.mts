import { readFile } from 'node:fs/promises'
import grpc from '@grpc/grpc-js'
import { ApplicationError } from '../../core/errors.mts'
import { isCatalogId, MAX_CATALOG_ID } from '../../core/unsigned.mts'

interface IdentityRequest {
  id?: string | undefined
  tableName?: string
  findAvailable?: boolean
  operation?: string
}

const unverifiable = () => new ApplicationError(grpc.status.FAILED_PRECONDITION, 'Cannot verify published catalogue identities')

async function readSnapshot(snapshotPath: string): Promise<unknown[]> {
  let snapshot: unknown
  try { snapshot = JSON.parse(await readFile(snapshotPath, 'utf8')) }
  catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return []
    throw unverifiable()
  }
  if (!snapshot || typeof snapshot !== 'object' || !('databases' in snapshot) || !Array.isArray(snapshot.databases)) {
    throw unverifiable()
  }
  return snapshot.databases
}

function reservedIds(rows: unknown[], tableName: string | undefined) {
  const reserved = new Set<number>()
  for (const row of rows) {
    if (!row || typeof row !== 'object' || !('id' in row) || !('name_table' in row)
      || typeof row.name_table !== 'string' || !row.name_table.trim()) throw unverifiable()
    const id = typeof row.id === 'number' ? String(row.id) : row.id
    if (!isCatalogId(id)) throw unverifiable()
    if (row.name_table === tableName) {
      throw new ApplicationError(grpc.status.FAILED_PRECONDITION, 'Source table name is reserved by an index plan')
    }
    reserved.add(Number(id))
  }
  return reserved
}

// The published catalogue belongs to an immutable resumable index plan. CRUD
// must not retire an ID and then silently reuse it for a different source.
export function createCatalogGuard(snapshotPath: string) {
  return async ({ id, tableName, findAvailable = false }: IdentityRequest) => {
    const reserved = reservedIds(await readSnapshot(snapshotPath), tableName)
    if (!reserved.size || (id && !reserved.has(Number(id)))) return
    if (!findAvailable || !id) {
      throw new ApplicationError(grpc.status.FAILED_PRECONDITION, 'Catalogue identity is reserved by an index plan; use a new explicit ID or rebuild the plan')
    }
    let next = Number(id)
    while (reserved.has(next)) next++
    if (next > MAX_CATALOG_ID) throw new ApplicationError(grpc.status.RESOURCE_EXHAUSTED, 'No catalogue IDs available')
    return String(next)
  }
}
