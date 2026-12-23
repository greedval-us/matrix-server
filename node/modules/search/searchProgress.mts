import type { SearchMeta__Output } from '../../../.cache/proto/base_search/SearchMeta.ts'

interface IndexCoverage {
  partial: boolean
  indexedShards: number
  totalShards: number
}

export interface SearchPage {
  total?: number
  complete?: boolean | undefined
  tookMs: number
}

/** One stream owns its counters. Shard queries validate their own batches and have no global total. */
export class SearchProgress {
  private readonly sharded: boolean
  private total: number | undefined
  private confirmed = true
  private returned = 0
  private tookMs = 0

  constructor(sharded: boolean) {
    this.sharded = sharded
  }

  addPage(page: SearchPage) {
    this.tookMs += page.tookMs
    if (this.sharded) return
    // Later scroll pages may report only the remaining hit count.
    this.total ??= page.total
    if (page.complete !== true) this.confirmed = false
  }

  recordHit() {
    this.returned++
  }

  get hasMatches() {
    return this.returned > 0
  }

  metadata(index: IndexCoverage): SearchMeta__Output {
    const complete = this.sharded || (this.confirmed && this.total === this.returned)
    return {
      total_hits: String(this.sharded ? this.returned : this.total ?? 0),
      returned_hits: String(this.returned),
      indexed_shards: index.indexedShards,
      total_shards: index.totalShards,
      partial: index.partial !== false || !complete,
      took_ms: this.tookMs,
    }
  }
}
