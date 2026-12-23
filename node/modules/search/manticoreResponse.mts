import type { Hit } from './searchSources.mts'
import { isRecord } from '../../core/values.mts'
import { parseNumbers } from './jsonSource.mts'

export class ManticoreError extends Error {}

function isHit(value: unknown): value is Hit {
  return isRecord(value) && (typeof value._id === 'string' || typeof value._id === 'number')
    && (value._source === undefined || isRecord(value._source))
}

function readHits(value: unknown): Hit[] {
  if (!Array.isArray(value)) return []
  if (!value.every(isHit)) throw new ManticoreError('Manticore returned an invalid search hit')
  return value
}

export function parseSearchResponse(text: string, requireComplete: boolean) {
  let body: unknown
  try {
    body = parseNumbers(text, (key, value, source) =>
      key === '_id' && !Number.isSafeInteger(value) ? source : value)
  } catch (error) {
    throw new ManticoreError(`Manticore returned invalid JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!isRecord(body)) throw new ManticoreError('Invalid Manticore response')
  if (body.error) {
    throw new ManticoreError(`Manticore search failed: ${String(body.error).slice(0, 500)}`)
  }
  const hitsNode = isRecord(body.hits) ? body.hits : {}
  const totalNode = hitsNode.total ?? 0
  const rawTotal = isRecord(totalNode) ? totalNode.value : totalNode
  const total = typeof rawTotal === 'number' || typeof rawTotal === 'string' ? Number(rawTotal) : 0
  const hasTotal = hitsNode.total != null && (typeof rawTotal === 'number'
    || (typeof rawTotal === 'string' && /^\d+$/.test(rawTotal)))
  const complete = !body.timed_out && !body.warning && hitsNode.total_relation === 'eq'
    && hasTotal && Number.isSafeInteger(total) && total >= 0 && Array.isArray(hitsNode.hits)
  if (requireComplete && !complete) {
    throw new ManticoreError('Manticore returned incomplete search results')
  }
  return {
    hits: readHits(hitsNode.hits),
    total: Number.isFinite(total) ? total : 0,
    complete,
    tookMs: Number(body.took ?? 0),
    scroll: typeof body.scroll === 'string' ? body.scroll : '',
  }
}
