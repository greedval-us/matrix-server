import assert from 'node:assert/strict'

export function present<T>(value: T | undefined | null): NonNullable<T> {
  assert.ok(value !== undefined && value !== null, 'Expected a value')
  return value
}
