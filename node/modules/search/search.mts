import type { DataBaseDA } from '../../../.cache/proto/database_all/DataBaseDA.ts'
import type { SearchRequest } from '../../../.cache/proto/base_search/SearchRequest.ts'
import type { SearchResult } from '../../../.cache/proto/base_search/SearchResult.ts'
import type { Settings } from '../../config.mts'
import type { SearchObservers } from '../../core/rpcTypes.mts'
import { SearchCapacity } from './searchCapacity.mts'
import { APPLICATION_ERROR_CODES, ApplicationError } from '../../core/errors.mts'
import { readDatabaseCatalog } from '../catalog/catalog.mts'
import { planSearch } from './searchPlan.mts'
import { searchFrames, type SearchPages } from './searchFrames.mts'
import { readIndexStatus } from './index-state.mts'
import { ManticoreClient, ManticoreError } from './manticore.mts'
import { InvalidSearchQuery, searchFieldNames } from './normalization.mts'
import { readPrefixShards as readPublishedPrefixShards } from './prefix-shards.mts'
import { SearchSources, type Catalog, type SourceReaders } from './searchSources.mts'
import { SearchSuggestions } from './searchSuggestions.mts'
import { SearchProgress } from './searchProgress.mts'

export { SearchCapacity }

export type SearchSettings = Pick<Settings,
  'indexStatePath' | 'databaseCatalogPath' | 'searchPageSize' | 'maxConcurrentSearches' |
  'manticoreUrl' | 'manticoreTable' | 'maxQueryTimeMs'>

type CatalogReader = (path: string) => Promise<Catalog & { databases: readonly { list: DataBaseDA }[] }>
type SearchOptions = { signal: AbortSignal | undefined }
export interface SearchEngine {
  searchAll(query: string, size: number, options: SearchOptions): SearchPages
  searchBroad(query: string, size: number, options: SearchOptions & { tables: string[] }): SearchPages
}

export interface SearchDependencies extends SourceReaders {
  readCatalog?: CatalogReader
  readStatus?: typeof readIndexStatus
  readPrefixShards?: typeof readPublishedPrefixShards
  manticore?: SearchEngine
}

export class SearchService {
  protected readonly settings: SearchSettings
  protected readonly readCatalog: CatalogReader
  private readonly readStatus: typeof readIndexStatus
  private readonly readPrefixShards: typeof readPublishedPrefixShards
  private readonly readers: SourceReaders
  private readonly capacity: SearchCapacity
  private readonly broadCapacity: SearchCapacity
  private readonly manticore: SearchEngine

  constructor(settings: SearchSettings, { manticore, readCatalog = readDatabaseCatalog, readStatus = readIndexStatus,
    readSourceMetadata, readFieldLabels, readPrefixShards = readPublishedPrefixShards }: SearchDependencies = {}) {
    this.settings = settings
    this.readCatalog = readCatalog
    this.readStatus = readStatus
    this.readPrefixShards = readPrefixShards
    this.readers = { readSourceMetadata, readFieldLabels }
    this.capacity = new SearchCapacity(settings.maxConcurrentSearches)
    this.broadCapacity = new SearchCapacity(1)
    this.manticore = manticore ?? new ManticoreClient({
      baseUrl: settings.manticoreUrl,
      table: settings.manticoreTable,
      maxQueryTimeMs: settings.maxQueryTimeMs,
    })
  }

  async *search(request: SearchRequest,
    { signal, onSearchFields, onSearchComplete }: Partial<SearchObservers> & { signal?: AbortSignal } = {}): AsyncGenerator<SearchResult> {
    if (signal?.aborted) return
    try {
      onSearchFields?.(searchFieldNames(request))
      const { expression, normalized, broad, sharded, pageSize } = planSearch(request, this.settings)
      signal?.throwIfAborted()
      const suggestions = new SearchSuggestions(normalized)
      const progress = new SearchProgress(sharded)
      let status
      const release = broad ? this.broadCapacity.acquire() : this.capacity.acquire()
      try {
        const plan = sharded ? await this.readPrefixShards(this.settings.indexStatePath) : null
        status = plan?.status ?? await this.readStatus(this.settings.indexStatePath)
        signal?.throwIfAborted()
        const catalog = await this.readCatalog(this.settings.databaseCatalogPath)
        signal?.throwIfAborted()
        const sources = new SearchSources(catalog, this.readers)
        const pages = plan
          ? this.manticore.searchBroad(expression, pageSize, { signal, tables: plan.tables })
          : this.manticore.searchAll(expression, pageSize, { signal })
        yield* searchFrames(pages, { sources, progress, suggestions, signal })
      } finally { release() }

      if (signal?.aborted) return
      const items = suggestions.snapshot()
      if (items.length) yield { object_add_search: { item: items } }
      if (signal?.aborted) return
      const meta = progress.metadata(status)
      yield { meta }
      // Run only after the last frame has been accepted by the transport.
      if (!signal?.aborted && !meta.partial) onSearchComplete?.(progress.hasMatches)
    } catch (error) {
      if (signal?.aborted) return
      if (error instanceof InvalidSearchQuery) throw new ApplicationError(APPLICATION_ERROR_CODES.INVALID_ARGUMENT, error.message)
      if (error instanceof ManticoreError) throw new ApplicationError(APPLICATION_ERROR_CODES.UNAVAILABLE, error.message)
      throw error
    }
  }

  async indexStatus() {
    const status = await this.readStatus(this.settings.indexStatePath)
    return {
      status: status.status,
      indexed_shards: status.indexedShards,
      total_shards: status.totalShards,
      current_shard: status.currentShard,
      progress_percent: status.progressPercent,
      updated_at: status.updatedAt,
    }
  }
}
