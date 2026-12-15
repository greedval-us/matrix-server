import { APPLICATION_ERROR_CODES, ApplicationError } from '../../core/errors.mjs'
import { readDatabaseCatalog } from '../catalog/catalog.mjs'
import { parseStoredFields } from './documents.mjs'
import { readIndexStatus } from './index-state.mjs'
import { ManticoreClient, ManticoreError } from './manticore.mjs'
import { InvalidSearchQuery, SEARCH_FIELDS, buildManticoreQuery } from './normalization.mjs'
import { readPrefixShards as readPublishedPrefixShards } from './prefix-shards.mjs'
import { SearchSources } from './searchSources.mts'
import { SearchSuggestions } from './searchSuggestions.mts'
import { SearchProgress } from './searchProgress.mts'

const MAX_SEARCH_PAGE_SIZE = 10_000

export class SearchCapacity {
  constructor(limit) {
    this.limit = limit
    this.active = 0
  }

  acquire() {
    if (this.active >= this.limit) {
      throw new ApplicationError(APPLICATION_ERROR_CODES.RESOURCE_EXHAUSTED, 'Too many concurrent searches')
    }
    this.active += 1
    let released = false
    return () => {
      if (released) return
      released = true
      this.active -= 1
    }
  }

  async run(action) {
    const release = this.acquire()
    try { return await action() }
    finally { release() }
  }
}

export class SearchService {
  constructor(settings, { manticore, readCatalog = readDatabaseCatalog, readStatus = readIndexStatus,
    readSourceMetadata, readFieldLabels, readPrefixShards = readPublishedPrefixShards } = {}) {
    this.settings = settings
    this.readCatalog = readCatalog
    this.readStatus = readStatus
    this.readPrefixShards = readPrefixShards
    this.readSourceMetadata = readSourceMetadata
    this.readFieldLabels = readFieldLabels
    this.capacity = new SearchCapacity(settings.maxConcurrentSearches)
    this.broadCapacity = new SearchCapacity(1)
    this.manticore = manticore ?? new ManticoreClient({
      baseUrl: settings.manticoreUrl,
      table: settings.manticoreTable,
      maxQueryTimeMs: settings.maxQueryTimeMs,
    })
  }

  async *search(request, { signal, onSearchFields, onSearchComplete } = {}) {
    if (signal?.aborted) return
    try {
      const values = Object.fromEntries(
        SEARCH_FIELDS.filter(field => request[field]).map(field => [field, request[field]]),
      )
      onSearchFields?.(Object.keys(values))
      const { expression, normalized } = buildManticoreQuery(values)
      const broad = normalized.some(query => query.field === 'number' && /^[0-9]{4,5}%$/.test(query.pattern))
      const sharded = broad && this.settings.manticoreTable === 'matrix_records'
      if (broad && !request.supports_large_results) {
        throw new ApplicationError(APPLICATION_ERROR_CODES.FAILED_PRECONDITION,
          'Для поиска по 4–5 начальным цифрам откройте обычный поиск в новой версии Matrix')
      }
      const requestedPageSize = Number.parseInt(request.limit ?? 0, 10) || this.settings.searchPageSize
      const pageSize = Math.min(Math.max(requestedPageSize, 1), MAX_SEARCH_PAGE_SIZE)
      const suggestions = new SearchSuggestions(normalized)
      const progress = new SearchProgress(sharded)
      let status
      const release = broad ? this.broadCapacity.acquire() : this.capacity.acquire()
      try {
        const plan = sharded ? await this.readPrefixShards(this.settings.indexStatePath) : null
        status = plan?.status ?? await this.readStatus(this.settings.indexStatePath)
        const catalog = await this.readCatalog(this.settings.databaseCatalogPath)
        if (signal?.aborted) return
        const sources = new SearchSources(catalog, this)
        const responses = plan
          ? this.manticore.searchBroad(expression, pageSize, { signal, tables: plan.tables })
          : this.manticore.searchAll(expression, pageSize, { signal })
        for await (const response of responses) {
          if (signal?.aborted) return
          progress.addPage(response)
          const { rows, live } = await sources.prepare(response.hits)
          for (const { hit, databaseId, rowId, published } of rows) {
            if (signal?.aborted) return
            const sourceName = published.name_table
            const source = sources.describe(published, live?.get(String(databaseId)))
            if (source) {
              const frame = await source
              if (signal?.aborted) return
              yield frame
              if (signal?.aborted) return
            }
            const fields = parseStoredFields(hit._source?.payload)
            if (!Object.hasOwn(fields, 'id')) fields.id = rowId
            yield { object_data: { source_name: sourceName, fields } }
            if (signal?.aborted) return
            progress.recordHit()
            suggestions.add(fields)
          }
        }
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
