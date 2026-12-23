import type { ModuleContext } from '../context.mts'
import { sendStream } from '../../core/streams.mts'
import { SearchService } from './search.mts'

export const searchModule = {
  id: 'search',
  register({ server, settings, repository, loadService, rpc }: ModuleContext) {
    const readSourceMetadata = repository?.searchSourceMetadata?.bind(repository)
    const readFieldLabels = repository?.searchFieldLabels?.bind(repository)
    const service = new SearchService(settings, { readSourceMetadata, readFieldLabels })
    server.addService(loadService('base_search.proto', 'base_search.BaseSearches'), {
      streamSearch: rpc.stream('search', 'StreamSearch', (call, observers) =>
        sendStream(call, options => service.search(call.request, { ...options, ...observers }))),
      getIndexStatus: rpc.unary('search', 'GetIndexStatus', () => service.indexStatus()),
    })
  },
}
