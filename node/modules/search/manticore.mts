import type { Hit } from './searchSources.mts'
import { ManticoreError, parseSearchResponse } from './manticoreResponse.mts'
export { ManticoreError }

interface ManticoreSettings {
  baseUrl: string
  table: string
  maxQueryTimeMs: number
  fetchImpl?: typeof fetch
}

interface SearchPayload {
  table: string
  query: { query_string: string }
  _source: string[]
  limit: number
  options: { max_query_time: number; scroll: string | true }
  sort?: { id: { order: 'asc' } }[]
}

interface SearchOptions { signal?: AbortSignal | undefined }

const BROAD_ID_WINDOW = 250_000
const BROAD_QUERY_TIME_MS = 120_000

function sqlString(value: string) {
  return `'${value.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`
}

function readDocumentIds(hits: Hit[], after: bigint) {
  return hits.map(hit => {
    const id = String(hit._id)
    if (!/^\d{1,20}$/.test(id) || BigInt(id) <= after) {
      throw new ManticoreError('Manticore returned invalid or unordered document IDs')
    }
    after = BigInt(id)
    return id
  })
}

export class ManticoreClient {
  private readonly baseUrl: string
  private readonly table: string
  private readonly maxQueryTimeMs: number
  private readonly fetch: typeof fetch

  constructor({ baseUrl, table, maxQueryTimeMs, fetchImpl = globalThis.fetch }: ManticoreSettings) {
    this.baseUrl = baseUrl
    this.table = table
    this.maxQueryTimeMs = maxQueryTimeMs
    this.fetch = fetchImpl
  }

  async request(payload: string | SearchPayload, signal?: AbortSignal, { sql = false, queryTimeMs = this.maxQueryTimeMs } = {}) {
    const controller = new AbortController()
    const abortRequest = () => controller.abort(signal?.reason)
    if (signal?.aborted) abortRequest()
    else signal?.addEventListener('abort', abortRequest, { once: true })
    const timeout = setTimeout(() => controller.abort(), queryTimeMs + 5000)

    try {
      const response = await this.fetch(`${this.baseUrl}/${sql ? 'sql' : 'search'}`, {
        method: 'POST',
        headers: { 'content-type': sql ? 'text/plain' : 'application/json' },
        body: sql && typeof payload === 'string' ? payload : JSON.stringify(payload),
        signal: controller.signal,
      })
      const text = await response.text()
      if (!response.ok) {
        throw new ManticoreError(`Manticore returned HTTP ${response.status}: ${text.slice(0, 500)}`)
      }
      return parseSearchResponse(text, sql)
    } catch (error) {
      if (error instanceof ManticoreError) throw error
      const reason = error instanceof Error ? (error.name === 'AbortError' ? 'request timed out' : error.message) : String(error)
      throw new ManticoreError(`Manticore is unavailable: ${reason}`)
    } finally {
      clearTimeout(timeout)
      signal?.removeEventListener('abort', abortRequest)
    }
  }

  async *searchBroad(query: string, pageSize: number, { signal, tables }: SearchOptions & { tables: readonly string[] }) {
    const options = { sql: true, queryTimeMs: BROAD_QUERY_TIME_MS }
    const queryOptions = `cutoff=0,threads=1,low_priority=1,max_query_time=${BROAD_QUERY_TIME_MS}`
    const match = sqlString(query)
    for (const table of tables) {
      if (!/^matrix_row_\d{4,}(,matrix_row_\d{4,})*$/.test(table)) {
        throw new ManticoreError('Invalid published shard name')
      }
      let after = 0n
      let remaining
      do {
        if (signal?.aborted) return
        const selection = await this.request(
          `SELECT id FROM ${table} WHERE MATCH(${match}) AND id>${after} ORDER BY id ASC LIMIT ${BROAD_ID_WINDOW} ` +
          `OPTION ranker=none,max_matches=${BROAD_ID_WINDOW},${queryOptions}`, signal, options)
        if ((remaining !== undefined && remaining !== selection.total)
          || selection.hits.length !== Math.min(selection.total, BROAD_ID_WINDOW)) {
          throw new ManticoreError('Manticore returned incomplete document IDs')
        }
        const ids = readDocumentIds(selection.hits, after)
        remaining = selection.total - ids.length
        const last = ids.at(-1)
        if (last !== undefined) after = BigInt(last)
        yield { hits: [], tookMs: selection.tookMs }

        for (let index = 0; index < ids.length; index += pageSize) {
          if (signal?.aborted) return
          const batch = ids.slice(index, index + pageSize)
          const page = await this.request(
            `SELECT id, payload FROM ${table} WHERE id IN (${batch.join(',')}) ORDER BY id ASC LIMIT ${batch.length} ` +
            `OPTION max_matches=${batch.length},${queryOptions}`, signal, options)
          if (page.hits.length !== batch.length || page.total !== batch.length
            || page.hits.some((hit, i) => String(hit._id) !== batch[i] || hit._source?.payload == null)) {
            throw new ManticoreError('Manticore did not return all requested documents')
          }
          yield page
        }
      } while (remaining > 0)
    }
  }

  async *searchAll(query: string, pageSize: number, { signal }: SearchOptions = {}) {
    let scroll: true | string = true
    let previousScroll = ''

    while (!signal?.aborted) {
      const payload: SearchPayload = {
        table: this.table,
        query: { query_string: query },
        _source: ['payload'],
        limit: pageSize,
        options: {
          max_query_time: this.maxQueryTimeMs,
          scroll,
        },
      }
      if (scroll === true) {
        payload.sort = [{ id: { order: 'asc' } }]
      }

      const page = await this.request(payload, signal)
      yield page

      if (page.hits.length === 0 || page.hits.length < pageSize || !page.scroll) return
      if (page.scroll === previousScroll) {
        throw new ManticoreError('Manticore returned the same scroll token twice')
      }
      previousScroll = page.scroll
      scroll = page.scroll
    }
  }
}
