import assert from 'node:assert/strict'
import test from 'node:test'
import { isCatalogId, isPositiveId, isUint64 } from '../node/core/unsigned.mts'
import { writeValues } from '../node/modules/workspace/resourcePolicy.mts'

test('decimal IDs and counters reject noncanonical, rounded and overflowing values', () => {
  for (const value of [null, 1, true, ['1'], '', ' 1', '+1', '1e3', '00', '-1', '01', '18446744073709551616']) {
    assert.equal(isUint64(value), false)
    assert.equal(isPositiveId(value), false)
    assert.equal(isCatalogId(value), false)
  }
  assert.ok(isUint64('0'))
  assert.ok(!isPositiveId('0'))
  assert.ok(isCatalogId('4294967295'))
  assert.ok(!isCatalogId('4294967296'))
  assert.ok(isPositiveId('18446744073709551615'))
})

test('workspace writes distinguish immutable catalogue identities, counters, flags and required names', () => {
  const values = { id: '4294967295', name_table: 'source_1', count: '0', search_number: '1' }
  assert.deepEqual(writeValues('data_base', values, true), Object.entries(values))
  for (const field of [{ id: '4294967296' }, { count: '18446744073709551616' }, { search_number: 'true' }]) {
    assert.throws(() => writeValues('data_base', { ...values, ...field }, true), { code: 3 })
  }
  for (const field of [{ id: '1' }, { name_table: 'other' }]) {
    assert.throws(() => writeValues('data_base', field, false), { code: 3 })
  }
  for (const field of [{ namespace: ' ' }, { name: ' ' }, { payload: '{' }]) {
    assert.throws(() => writeValues('work_items', { namespace: 'ns', name: 'job', ...field }, true), { code: 3 })
  }
})
