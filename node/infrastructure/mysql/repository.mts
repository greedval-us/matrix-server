import type { Pool, ResultSetHeader, RowDataPacket } from 'mysql2/promise'
import type { LogEntry } from '../../core/audit.mts'
import { CatalogReader } from './catalogReader.mts'
import { OperationalLog } from './operationalLog.mts'
import { unavailable, type Parameter, type Row } from './operationalSql.mts'
import { fail, type Resource, type Values } from '../../modules/workspace/resourcePolicy.mts'
import { WorkspaceRows, type CatalogGuard } from './workspaceRows.mts'

export class OperationalRepository {
  private readonly pool: Pick<Pool, 'execute'>
  private readonly rows: WorkspaceRows
  private readonly catalog: CatalogReader
  private readonly log: OperationalLog

  constructor(pool: Pick<Pool, 'execute'>, { catalogGuard = async () => {} }: { catalogGuard?: CatalogGuard } = {}) {
    this.pool = pool
    const execute = this.execute.bind(this)
    this.rows = new WorkspaceRows(execute, catalogGuard)
    this.catalog = new CatalogReader(execute)
    this.log = new OperationalLog(execute)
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

  list(resource: string, page?: { limit?: unknown; offset?: unknown }) { return this.rows.list(resource, page) }
  get(resource: Resource, id: unknown) { return this.rows.get(resource, id) }
  create(resource: Resource, values: Values) { return this.rows.create(resource, values) }
  update(resource: Resource, id: string, values: Values) { return this.rows.update(resource, id, values) }
  delete(resource: Resource, id: string) { return this.rows.delete(resource, id) }
  catalogRows() { return this.catalog.catalogRows() }
  searchFieldLabels() { return this.catalog.searchFieldLabels() }
  searchSourceMetadata(ids: readonly (string | number)[]) { return this.catalog.searchSourceMetadata(ids) }
  appendLog(entry: LogEntry) { return this.log.appendLog(entry) }
}
