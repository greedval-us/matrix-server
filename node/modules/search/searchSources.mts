import type { DataBase } from '../../../.cache/proto/base_search/DataBase.ts'
import type { SearchResult } from '../../../.cache/proto/base_search/SearchResult.ts'
import { APPLICATION_ERROR_CODES } from '../../core/errors.mts'
import { decodeDocumentId } from './documents.mts'

type Published = DataBase & { name_table: string }
export type Hit = { _id: number | string; _source?: { payload?: unknown } }
export type Catalog = { byId: ReadonlyMap<number, { search: Published }> }
export interface SourceMetadata {
  id: string | number
  name_table: string
  name: string | null
  info: string | null
}
export interface FieldLabel { field_key: string; label: string }
export interface SourceReaders {
  readSourceMetadata?: ((ids: number[]) => Promise<SourceMetadata[]>) | undefined
  readFieldLabels?: (() => Promise<FieldLabel[]>) | undefined
}

function unavailable(error: unknown) {
  return typeof error === 'object' && error !== null && 'code' in error &&
    error.code === APPLICATION_ERROR_CODES.UNAVAILABLE
}

// This cache is scoped to a single stream. The published table identity always wins.
export class SearchSources {
  private readonly sent = new Set<string>()
  private readonly catalog: Catalog
  private readMetadata: SourceReaders['readSourceMetadata']
  private readonly readLabels: SourceReaders['readFieldLabels']

  constructor(catalog: Catalog, readers: SourceReaders) {
    this.catalog = catalog
    this.readMetadata = readers.readSourceMetadata
    this.readLabels = readers.readFieldLabels
  }

  async prepare(hits: Hit[]) {
    const ids = new Set<number>()
    const rows = hits.map(hit => {
      const { databaseId, rowId } = decodeDocumentId(hit._id)
      const published = this.catalog.byId.get(databaseId)?.search
      if (!published) throw new Error(`Database ${databaseId} is missing from the catalog`)
      if (!this.sent.has(published.name_table)) ids.add(databaseId)
      return { hit, databaseId, rowId, published }
    })
    const live = await this.lookup(ids)
    return { rows, live }
  }

  private async lookup(ids: Set<number>) {
    if (!this.readMetadata || !ids.size) return
    try {
      const rows = await this.readMetadata([...ids])
      return new Map(rows.map(row => [String(row.id), row]))
    } catch (error) {
      if (!unavailable(error)) throw error
      this.readMetadata = undefined
      return undefined
    }
  }

  // A repeated source is skipped synchronously, even on very large pages.
  describe(published: Published, current: SourceMetadata | undefined) {
    if (this.sent.has(published.name_table)) return
    this.sent.add(published.name_table)
    const metadata = current && current.name_table === published.name_table
      ? { ...published, name: String(current.name ?? ''), info: String(current.info ?? '') }
      : published
    const source: SearchResult = { object_data_base: metadata }
    return this.sent.size === 1 && this.readLabels ? this.withLabels(source, this.readLabels) : source
  }

  private async withLabels(source: SearchResult, read: NonNullable<SourceReaders['readFieldLabels']>) {
    try {
      const rows = await read()
      if (rows.length) source.field_labels = Object.fromEntries(rows.map(({ field_key, label }) => [field_key, label]))
    } catch (error) {
      if (!unavailable(error)) throw error
    }
    return source
  }
}
