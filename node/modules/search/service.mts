import { createAuthorizer } from '../../core/auth.mts'
import { createRpcHandlers } from '../../core/rpc.mts'
import { sendStream } from '../../core/streams.mts'
import { SearchService, type SearchDependencies, type SearchSettings } from './search.mts'

export { SearchCapacity } from './search.mts'

// Compatibility adapter for consumers of node/service.mts. The application
// registers SearchService directly behind its shared authorization/audit layer.
export class MatrixSearchService extends SearchService {
  readonly authorize
  readonly streamSearch
  readonly getIndexStatus
  readonly streamDatabaseAll

  constructor(settings: SearchSettings & { apiKey?: string },
    { requireSharedKey = true, ...dependencies }: SearchDependencies & { requireSharedKey?: boolean } = {}) {
    super(settings, dependencies)
    this.authorize = requireSharedKey
      ? createAuthorizer({ ...settings, authMode: 'shared' })
      : async () => {}
    const rpc = createRpcHandlers({ authorize: this.authorize, audit: { record() {} } })
    this.streamSearch = rpc.stream('search', 'StreamSearch', call =>
      sendStream(call, options => this.search(call.request, options)))
    this.getIndexStatus = rpc.unary('search', 'GetIndexStatus', () => this.indexStatus())
    this.streamDatabaseAll = rpc.stream('catalog', 'StreamDatabaseAll', call =>
      sendStream(call, async function* (this: MatrixSearchService) {
        const catalog = await this.readCatalog(settings.databaseCatalogPath)
        for (const database of catalog.databases) yield database.list
      }.bind(this)))
  }
}
