import { parseNumbers, rawNumber, isRawNumber } from './jsonSource.mts'

const DOCUMENT_ID_DIVISOR = 1n << 32n

export function decodeDocumentId(value: string | number | bigint) {
  let id
  try {
    id = BigInt(value)
  } catch {
    throw new Error(`Manticore returned an invalid document id: ${value}`)
  }
  const databaseId = Number(id / DOCUMENT_ID_DIVISOR)
  const rowId = id % DOCUMENT_ID_DIVISOR
  if (!Number.isSafeInteger(databaseId) || databaseId <= 0 || rowId <= 0n) {
    throw new Error(`Manticore returned an invalid document id: ${value}`)
  }
  return { databaseId, rowId: rowId.toString() }
}

export function parseStoredFields(value: unknown): Record<string, string> {
  let source
  try {
    // Imported JSON can contain numeric identifiers beyond JavaScript's exact
    // integer range. Keep their source spelling even inside nested results.
    source = typeof value === 'string' ? parseNumbers(value, (_key, _number, source) => rawNumber(source)) : value
  } catch (error) {
    throw new Error(`Manticore returned invalid row JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!source || typeof source !== 'object' || Array.isArray(source) || isRawNumber(source)) {
    throw new Error('Manticore returned an invalid stored row')
  }
  return Object.fromEntries(Object.entries(source).map(([key, fieldValue]) => {
    if (fieldValue == null) return [key, '']
    if (typeof fieldValue === 'object') return [key, JSON.stringify(fieldValue)]
    return [key, String(fieldValue)]
  }))
}
