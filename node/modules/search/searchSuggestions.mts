import { SEARCH_FIELDS } from './normalization.mts'

const MAX_SEARCH_SUGGESTIONS = 50

export class SearchSuggestions {
  private readonly requested: Map<string, string>
  private readonly values = new Map<string, { key: string; value: string }>()

  constructor(normalized: { field: string; pattern: string }[]) {
    this.requested = new Map(normalized.map(query => [query.field, query.pattern.toLocaleLowerCase()]))
  }

  add(fields: Record<string, string>) {
    if (this.values.size >= MAX_SEARCH_SUGGESTIONS) return
    for (const key of SEARCH_FIELDS) {
      const value = String(fields[key] || '').trim()
      if (!value || value.toLocaleLowerCase() === this.requested.get(key)) continue
      this.values.set(`${key}\u0000${value}`, { key, value })
      if (this.values.size >= MAX_SEARCH_SUGGESTIONS) return
    }
  }

  snapshot() { return [...this.values.values()] }
}
