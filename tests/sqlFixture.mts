import assert from 'node:assert/strict'
import { mock } from 'node:test'
import { createPool } from 'mysql2/promise'

export type SqlValues = (string | number | null | Buffer)[]
export interface Query { sql: string; params: SqlValues; source?: string; action?: never }
export type SqlCall = Query | { action: string; sql?: never; params?: never; source?: never }

export function queryAt(calls: readonly (SqlCall | string)[], index: number) {
  const call = calls.at(index)
  assert.ok(call && typeof call !== 'string' && call.sql !== undefined, 'Expected a query at ' + index)
  return call
}

// mysql2 exposes overloaded generic methods. Fixtures only implement their SQL-string form.
interface FixturePool {
  execute?(sql: string, params: SqlValues): Promise<unknown[]>
  getConnection?(): Promise<{ execute(sql: string, params: SqlValues): Promise<unknown[]> }>
}
export function mysqlPool(fixture: FixturePool) {
  // Pools connect lazily. Both paths to a real connection are replaced before use.
  const pool = createPool({ connectionLimit: 1 })
  const unexpected = () => assert.fail('Unexpected database access')
  mock.method(pool, 'execute', fixture.execute ?? unexpected)
  mock.method(pool, 'getConnection', fixture.getConnection ?? unexpected)
  return pool
}

export function codedError(error: unknown): error is Error & { code: number; metadataRolledBack?: boolean } {
  return error instanceof Error && 'code' in error && typeof error.code === 'number'
}
