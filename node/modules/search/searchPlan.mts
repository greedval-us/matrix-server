import type { SearchRequest } from '../../../.cache/proto/base_search/SearchRequest.ts'
import type { Settings } from '../../config.mts'
import { APPLICATION_ERROR_CODES, ApplicationError } from '../../core/errors.mts'
import { buildManticoreQuery } from './normalization.mts'

const MAX_SEARCH_PAGE_SIZE = 10_000

export function planSearch(request: SearchRequest, settings: Pick<Settings, 'searchPageSize' | 'manticoreTable'>) {
  const { expression, normalized } = buildManticoreQuery(request)
  const broad = normalized.some(query => query.field === 'number' && /^[0-9]{4,5}%$/.test(query.pattern))
  if (broad && !request.supports_large_results) {
    throw new ApplicationError(APPLICATION_ERROR_CODES.FAILED_PRECONDITION,
      'Для поиска по 4–5 начальным цифрам откройте обычный поиск в новой версии Matrix')
  }
  const requested = Number.parseInt(String(request.limit ?? 0), 10) || settings.searchPageSize
  return {
    expression, normalized, broad,
    sharded: broad && settings.manticoreTable === 'matrix_records',
    pageSize: Math.min(Math.max(requested, 1), MAX_SEARCH_PAGE_SIZE),
  }
}
