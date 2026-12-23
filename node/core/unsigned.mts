const UINT64_MAX = 18_446_744_073_709_551_615n
export const MAX_CATALOG_ID = 4_294_967_295

// Proto and MySQL exchange decimal strings. Never round a 64-bit identity through Number.
export function isUint64(value: unknown): value is string {
  return typeof value === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(value) && BigInt(value) <= UINT64_MAX
}

export function isPositiveId(value: unknown): value is string {
  return isUint64(value) && value !== '0'
}

export function isCatalogId(value: unknown): value is string {
  return isPositiveId(value) && BigInt(value) <= MAX_CATALOG_ID
}
