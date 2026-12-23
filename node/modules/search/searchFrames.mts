import type { SearchResult } from '../../../.cache/proto/base_search/SearchResult.ts'
import { parseStoredFields } from './documents.mts'
import type { SearchProgress, SearchPage } from './searchProgress.mts'
import type { Hit, SearchSources } from './searchSources.mts'
import type { SearchSuggestions } from './searchSuggestions.mts'

export type SearchPages = AsyncIterable<SearchPage & { hits: Hit[] }>

interface FrameContext {
  sources: SearchSources
  progress: SearchProgress
  suggestions: SearchSuggestions
  signal: AbortSignal | undefined
}

// Count a row only after the consumer resumes the stream. Returning early must close the upstream cursor.
export async function* searchFrames(pages: SearchPages,
  { sources, progress, suggestions, signal }: FrameContext): AsyncGenerator<SearchResult> {
  for await (const page of pages) {
    signal?.throwIfAborted()
    progress.addPage(page)
    const { rows, live } = await sources.prepare(page.hits)
    signal?.throwIfAborted()
    for (const { hit, databaseId, rowId, published } of rows) {
      const description = sources.describe(published, live?.get(String(databaseId)))
      if (description) {
        const frame = await description
        signal?.throwIfAborted()
        yield frame
        signal?.throwIfAborted()
      }
      const fields = parseStoredFields(hit._source?.payload)
      if (!Object.hasOwn(fields, 'id')) fields.id = rowId
      yield { object_data: { source_name: published.name_table, fields } }
      signal?.throwIfAborted()
      progress.recordHit()
      suggestions.add(fields)
    }
  }
}
