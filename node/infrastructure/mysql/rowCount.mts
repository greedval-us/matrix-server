export function rowCount(row: Record<string, unknown> | undefined): number {
  const value = row?.total
  if (typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value))) {
    const count = Number(value)
    if (Number.isSafeInteger(count) && count >= 0) return count
  }
  throw new Error('Invalid COUNT result from MySQL')
}
