// Node supplies the original number token to the JSON reviver. Preserve it for
// identifiers that cannot round-trip through a JavaScript number.
export function parseNumbers(text: string, convert: (key: string, value: number, source: string) => unknown): unknown {
  return JSON.parse(text, (key: string, value: unknown, context?: { source?: string }) => {
    if (typeof value !== 'number') return value
    if (typeof context?.source !== 'string') throw new Error('JSON number source is unavailable')
    return convert(key, value, context.source)
  })
}

export function rawNumber(source: string): unknown {
  if (!('rawJSON' in JSON) || typeof JSON.rawJSON !== 'function') throw new Error('Raw JSON is unavailable')
  return JSON.rawJSON(source)
}

export function isRawNumber(value: unknown): boolean {
  return 'isRawJSON' in JSON && typeof JSON.isRawJSON === 'function' && JSON.isRawJSON(value) === true
}
