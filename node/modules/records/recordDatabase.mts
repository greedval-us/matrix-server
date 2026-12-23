import { ApplicationError, APPLICATION_ERROR_CODES as codes } from '../../core/errors.mts'

type Parameter = string | number | null
export type StoredRow = Record<string, unknown>

function isStoredRow(value: unknown): value is StoredRow {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

interface Executor {
  execute(sql: string, parameters: Parameter[]): Promise<[unknown, ...unknown[]]>
}
export interface RecordConnection extends Executor {
  beginTransaction(): Promise<void>
  commit(): Promise<void>
  rollback(): Promise<void>
  release(): void
  destroy(): void
}
export interface RecordPool extends Executor {
  getConnection(): Promise<RecordConnection>
}

function databaseError(error: unknown) {
  if (error instanceof ApplicationError) return error
  if (typeof error === 'object' && error && 'code' in error && error.code === 'ER_DUP_ENTRY') {
    return new ApplicationError(codes.ALREADY_EXISTS, 'Control record already exists')
  }
  return new ApplicationError(codes.UNAVAILABLE, 'Operational database is unavailable')
}

// Pool cleanup must preserve the transaction outcome, including rollback evidence.
function releaseConnection(connection: RecordConnection | undefined, dirty: boolean) {
  if (!connection) return
  if (!dirty) {
    try { connection.release(); return } catch { /* Discard the unusable connection. */ }
  }
  try { connection.destroy() } catch {}
}

export class RecordDatabase {
  private readonly pool: RecordPool
  constructor(pool: RecordPool) { this.pool = pool }

  private async execute(sql: string, parameters: Parameter[] = [], target: Executor = this.pool) {
    try { const [result] = await target.execute(sql, parameters); return result }
    catch (error) { throw databaseError(error) }
  }

  async select(sql: string, parameters: Parameter[], connection?: RecordConnection): Promise<StoredRow[]> {
    const result = await this.execute(sql, parameters, connection)
    if (!Array.isArray(result) || !result.every(isStoredRow)) throw databaseError(result)
    return result
  }

  async write(sql: string, parameters: Parameter[], connection?: RecordConnection) {
    const result = await this.execute(sql, parameters, connection)
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw databaseError(result)
    const affectedRows = 'affectedRows' in result ? result.affectedRows : undefined
    const insertId = 'insertId' in result ? result.insertId : undefined
    if (typeof affectedRows !== 'number' && typeof insertId !== 'number' && typeof insertId !== 'string') {
      throw databaseError(result)
    }
    return { insertId, affectedRows }
  }

  async transaction<T>(operation: (connection: RecordConnection) => Promise<T>): Promise<T> {
    let connection: RecordConnection | undefined
    let started = false
    let commitAttempted = false
    let dirty = false
    try {
      connection = await this.pool.getConnection()
      await connection.beginTransaction()
      started = true
      const result = await operation(connection)
      commitAttempted = true
      await connection.commit()
      return result
    } catch (error) {
      let rolledBack = !started
      if (started && connection) {
        try { await connection.rollback(); rolledBack = true }
        catch { dirty = true }
      }
      const safe = databaseError(error)
      const failure = new ApplicationError(safe.code, safe.message)
      // Only this transaction's evidence can authorize removal of staged bytes.
      // A successful ROLLBACK after a lost COMMIT response cannot undo a COMMIT
      // that MySQL already completed, so that outcome must remain uncertain.
      if (!commitAttempted && rolledBack) {
        Object.defineProperty(failure, 'metadataRolledBack', { value: true })
      }
      throw failure
    } finally {
      releaseConnection(connection, dirty)
    }
  }
}
