import { present } from './expectValue.mts'
import { mysqlPool, queryAt, type Query, type SqlValues } from './sqlFixture.mts'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import test from 'node:test'
import { DeviceAccessRepository } from '../node/infrastructure/mysql/device-access.mts'
import { OperationalRepository } from '../node/infrastructure/mysql/repository.mts'
import { SEARCH_FIELDS } from '../node/modules/search/normalization.mts'

const claim = {
  keyDigest: randomBytes(32), deviceKey: randomBytes(44), nonce: randomBytes(16),
  now: 1_800_000_000_000, expiresAt: 1_800_000_120_000,
}

const emptySearchUsage = [{
  searchRequests: '0', withMatches: '0', withoutMatches: '0', knownFields: '0',
  averageMs: null, p95SuccessMs: null, field: null,
}]

function poolWithResponses(responses: unknown[]) {
  const actions: (string | Query)[] = []
  const connection = {
    beginTransaction: async () => actions.push('begin'),
    execute: async (sql: string, params: SqlValues) => {
      actions.push({ sql, params })
      const response = responses.shift()
      if (response instanceof Error) throw response
      return [response]
    },
    commit: async () => actions.push('commit'),
    rollback: async () => actions.push('rollback'),
    release: () => actions.push('release'),
  }
  const pool = { getConnection: async () => connection, execute: connection.execute }
  return { actions, pool: mysqlPool(pool) }
}

test('claim locks an unrevoked key and commits its nonce and first device together', async () => {
  const { actions, pool } = poolWithResponses([[{ id: '12', device_key: null }], {}, {}, {}, {}])
  const repository = new DeviceAccessRepository(pool, { now: () => claim.now })
  assert.equal(await repository.authorize(claim), '12')
  assert.equal(actions[0], 'begin')
  assert.match(queryAt(actions, 1).sql, /WHERE `key_digest` = \? AND `revoked_at` IS NULL FOR UPDATE/)
  assert.deepEqual(queryAt(actions, 1).params, [claim.keyDigest])
  assert.match(queryAt(actions, 2).sql, /INSERT INTO `access_key_nonces`/)
  assert.deepEqual(queryAt(actions, 2).params, ['12', claim.nonce, claim.expiresAt])
  assert.match(queryAt(actions, 3).sql, /SET `device_key` = \?, `activated_at` = CURRENT_TIMESTAMP\(3\)/)
  assert.deepEqual(queryAt(actions, 3).params, [claim.deviceKey, '12'])
  assert.ok(actions.indexOf('commit') < actions.indexOf('release'))
})

test('a different key is forbidden and rolls back without updating the binding', async () => {
  const { actions, pool } = poolWithResponses([[{ id: '12', device_key: randomBytes(44) }]])
  await assert.rejects(new DeviceAccessRepository(pool, { now: () => claim.now }).authorize(claim), { code: 7, message: 'API key is already bound to another device' })
  assert.deepEqual(actions.slice(-2), ['rollback', 'release'])
  assert.ok(!actions.some(action => typeof action !== 'string' && action.sql?.startsWith('UPDATE')))
})

test('a replay and an absent or revoked key roll back without updating the binding', async () => {
  const duplicate = Object.assign(new Error('secret database detail'), { code: 'ER_DUP_ENTRY' })
  for (const responses of [[[{ id: '12', device_key: claim.deviceKey }], duplicate], [[]]]) {
    const { actions, pool } = poolWithResponses(responses)
    assert.equal(await new DeviceAccessRepository(pool, { now: () => claim.now }).authorize(claim), null)
    assert.deepEqual(actions.slice(-2), ['rollback', 'release'])
    assert.ok(!actions.some(action => typeof action !== 'string' && action.sql?.startsWith('UPDATE')))
  }
})

test('issue stores only a digest and returns the raw key to the administrator once', async () => {
  const { actions, pool } = poolWithResponses([{ insertId: 17 }])
  const issued = await new DeviceAccessRepository(pool).issue('Operator')
  assert.equal(issued.id, '17')
  assert.match(issued.apiKey, /^mxk_[A-Za-z0-9_-]{43}$/)
  assert.deepEqual(queryAt(actions, 0).params, ['Operator', createHash('sha256').update(issued.apiKey).digest()])
})

test('audit stores key ID and operation metadata without the key, proof or request body', async () => {
  const { actions, pool } = poolWithResponses([{}])
  await new OperationalRepository(pool).appendLog({
    accessKeyId: '12', module: 'search', method: 'GetIndexStatus', statusCode: 0, durationMs: 4,
    ...{ apiKey: 'secret key', signature: 'secret proof', request: 'private search' },
  })
  assert.match(queryAt(actions, 0).sql, /INSERT INTO `access_key_logs`/)
  assert.deepEqual(queryAt(actions, 0).params, ['12', 'search', 'GetIndexStatus', 0, 4])
})

test('a proof that expires while waiting for the row lock cannot authorize', async () => {
  const { actions, pool } = poolWithResponses([[{ id: '12', device_key: claim.deviceKey }]])
  const repository = new DeviceAccessRepository(pool, { now: () => claim.expiresAt + 1 })
  assert.equal(await repository.authorize(claim), null)
  assert.deepEqual(actions.slice(-2), ['rollback', 'release'])
  assert.ok(!actions.some(action => typeof action !== 'string' && action.sql?.startsWith('INSERT')))
})

test('rename changes only the label and handles unchanged and missing keys', async () => {
  const id = '18446744073709551615'
  const { actions, pool } = poolWithResponses([
    { affectedRows: 1 }, { affectedRows: 0 }, [{ label: 'Сотрудник' }], { affectedRows: 0 }, [],
  ])
  const repository = new DeviceAccessRepository(pool)
  assert.deepEqual(await repository.rename(id, ' Сотрудник '), { id, label: 'Сотрудник' })
  assert.deepEqual(await repository.rename(id, 'Сотрудник'), { id, label: 'Сотрудник' })
  assert.equal(await repository.rename('3', 'Missing'), null)
  await assert.rejects(repository.rename(id, 'bad\nlabel'), { code: 3 })
  await assert.rejects(repository.rename('18446744073709551616', 'Valid'), { code: 3 })
  assert.equal(actions.length, 5)
  assert.match(queryAt(actions, 0).sql, /^UPDATE `access_keys` SET `label` = \? WHERE `id` = CAST\(\? AS UNSIGNED\)$/)
  assert.deepEqual(queryAt(actions, 0).params, ['Сотрудник', id])
})

test('log page filters and advances by exact unsigned ID while returning only a bounded page', async () => {
  const id = '18446744073709551615'
  const before = '18446744073709551614'
  const from = '2026-11-11 00:00:00'
  const first = { id: '18446744073709551613', access_key_id: id, label: 'Operator', status_code: 7 }
  const next = { id: '18446744073709551612', access_key_id: id, label: 'Operator', status_code: 16 }
  const { actions, pool } = poolWithResponses([[first, next], [next]])
  const repository = new DeviceAccessRepository(pool)
  assert.deepEqual(await repository.logPage({ id, before, from, method: 'GetIndexStatus', result: 'error', limit: 1 }), {
    logs: [first], nextCursor: first.id,
  })
  assert.deepEqual(await repository.logPage({ before: first.id, limit: 1 }), { logs: [next], nextCursor: null })
  assert.match(queryAt(actions, 0).sql, /l\.`access_key_id` = CAST\(\? AS UNSIGNED\)/)
  assert.match(queryAt(actions, 0).sql, /l\.`id` < CAST\(\? AS UNSIGNED\)/)
  assert.match(queryAt(actions, 0).sql, /l\.`status_code` NOT IN \(0, 1\)/)
  assert.match(queryAt(actions, 0).sql, /ORDER BY l\.`id` DESC LIMIT \?/)
  assert.doesNotMatch(queryAt(actions, 0).sql, /key_digest|device_key|nonce/)
  assert.deepEqual(queryAt(actions, 0).params, [id, from, 'GetIndexStatus', before, 2])
  assert.deepEqual(queryAt(actions, 1).params, [first.id, 2])
})

test('journal and analytics reject unsupported outcomes before issuing SQL', async () => {
  const { pool, actions } = poolWithResponses([])
  const repository = new DeviceAccessRepository(pool)
  await assert.rejects(repository.logPage({ result: 'other' }), { code: 3 })
  await assert.rejects(repository.analytics('2026-11-11', undefined, 'other'), { code: 3 })
  assert.deepEqual(actions, [])
})

test('an absent analytics summary becomes an operational error instead of an incomplete report', async () => {
  const { pool } = poolWithResponses(Array.from({ length: 8 }, () => []))
  await assert.rejects(new DeviceAccessRepository(pool).analytics('2026-11-11'), { code: 14 })
})

test('analytics converts aggregate values while preserving bigint key IDs', async () => {
  const id = '18446744073709551615'
  const from = '2026-11-11 00:00:00'
  const { actions, pool } = poolWithResponses([
    [{ total: '4', bound: '2', pending: '1', revoked: '1', ownerCount: '3' }],
    [{ requests: '3', errors: '1', successes: '2', cancelled: '0', checks: '0', activeOwners: '1',
      activeKeys: '1', averageMs: '12.5000', lastActivity: '2026-11-11 10:00:00.123' }],
    [{ day: '2026-11-11', requests: '3', errors: '1', successes: '2', cancelled: '0', checks: '0' }],
    [{ id, label: 'Operator', requests: '3', errors: '1' }],
    [], [], [], emptySearchUsage,
  ])
  const { usage, ...legacy } = await new DeviceAccessRepository(pool).analytics(from)
  assert.deepEqual(legacy, {
    keys: { total: 4, bound: 2, pending: 1, revoked: 1 },
    totals: { requests: 3, errors: 1, activeKeys: 1, averageMs: 12.5 },
    daily: [{ day: '2026-11-11', requests: 3, errors: 1 }],
    topKeys: [{ id, label: 'Operator', requests: 3, errors: 1 }],
  })
  assert.equal(usage.actions, 3)
  assert.equal(usage.ownerCount, 3)
  assert.deepEqual(usage.search, {
    requests: 0, withMatches: 0, withoutMatches: 0, unknown: 0, knownFields: 0,
    averageMs: null, p95SuccessMs: null, fields: [],
  })
  assert.deepEqual(actions.map((_, index) => queryAt(actions, index).params), [[], [from], [from], [from], [from], [from], [from], [from, ...SEARCH_FIELDS]])
  for (const { sql } of actions.slice(1).map((_, i) => queryAt(actions, i + 1))) {
    assert.match(sql, /WHERE l\.`created_at` >= \?/)
    if (!sql.includes('filtered_logs') && !sql.includes('filtered_searches')) assert.match(sql, /`status_code` NOT IN \(0, 1\)/)
    assert.doesNotMatch(sql, /key_digest|device_key|nonce/)
  }
})

test('owner analytics binds an exact label across all aggregates before ranking keys', async () => {
  const owner = "Оператор О'Нил"
  const from = '2026-11-11 00:00:00'
  const { actions, pool } = poolWithResponses([
    [{ total: '3', bound: '1', pending: '1', revoked: '1', ownerCount: '1' }],
    [{ requests: '3', errors: '1', successes: '2', cancelled: '0', checks: '1', activeOwners: '1',
      activeKeys: '2', averageMs: '4.0000', lastActivity: '2026-11-11 10:00:00.123' }],
    [{ day: '2026-11-11', requests: '3', errors: '1', successes: '2', cancelled: '0', checks: '1' }],
    [{ id: '8', label: owner, requests: '2', errors: '1' }, { id: '9', label: owner, requests: '1', errors: '0' }],
    [], [], [], emptySearchUsage,
  ])
  const stats = await new DeviceAccessRepository(pool).analytics(from, owner)
  assert.deepEqual(stats.keys, { total: 3, bound: 1, pending: 1, revoked: 1 })
  assert.deepEqual(stats.totals, { requests: 3, errors: 1, activeKeys: 2, averageMs: 4 })
  assert.deepEqual(stats.topKeys.map(key => key.id), ['8', '9'])
  assert.deepEqual(actions.map((_, index) => queryAt(actions, index).params), [[owner], [from, owner], [from, owner], [from, owner], [from, owner, owner], [from, owner], [from, owner], [from, owner, ...SEARCH_FIELDS]])
  for (const { sql } of actions.map((_, i) => queryAt(actions, i))) {
    assert.match(sql, /CAST\(k\.`label` AS BINARY\) = CAST\(\? AS BINARY\)/)
    assert.ok(!sql.includes(owner))
  }
  for (const { sql } of actions.slice(1).map((_, i) => queryAt(actions, i + 1))) assert.match(sql, /l\.`access_key_id` IN \(SELECT k\.`id` FROM `access_keys` k WHERE/)
  assert.match(queryAt(actions, 3).sql, /CAST\(\? AS BINARY\)\)\s+GROUP BY l\.`access_key_id`/)
})

test('analytics distinguishes owner actions from checks and maps latency and outcome summaries', async () => {
  const owner = 'Оператор'
  const from = '2026-11-11 00:00:00'
  const lastActivity = '2026-11-11 08:00:00.123'
  const metrics = { requests: '4', successes: '2', errors: '1', cancelled: '1', checks: '1' }
  const keys = { total: '3', bound: '2', pending: '0', revoked: '1' }
  const search = { searchRequests: '1', withMatches: '0', withoutMatches: '0' }
  const { actions, pool } = poolWithResponses([
    [{ ...keys, ownerCount: '1' }], [{ ...metrics, activeKeys: '2', activeOwners: '1', averageMs: '5.5000', lastActivity }],
    [{ ...metrics, day: '2026-11-11' }], [],
    [{ ...keys, ...metrics, ...search, label: owner, activeKeys: '2', averageMs: '5.5', lastActivity }],
    [{ ...metrics, module: 'search', method: 'StreamSearch', averageMs: '6.5', p95SuccessMs: '10', lastActivity },
      { requests: '1', successes: '0', errors: '1', cancelled: '0', module: 'records', method: 'GetCapabilities',
        averageMs: '1', p95SuccessMs: null, lastActivity }],
    [{ code: '14', requests: '1' }],
    [{ ...search, knownFields: '1', averageMs: '18.5', p95SuccessMs: null, field: 'number', fieldRequests: '1' }],
  ])
  const { usage } = await new DeviceAccessRepository(pool).analytics(from, owner, 'error')
  assert.deepEqual([usage.actions, usage.checks, usage.activeOwners, usage.lastActivity], [3, 1, 1, lastActivity])
  assert.deepEqual(usage.daily[0], { day: '2026-11-11', requests: 4, successes: 2, errors: 1, cancelled: 1, actions: 3, checks: 1 })
  assert.deepEqual(present(usage.owners[0]).keys, { total: 3, bound: 2, pending: 0, revoked: 1 })
  assert.equal(present(usage.owners[0]).actions, 3)
  const counts = { requests: 1, withMatches: 0, withoutMatches: 0, unknown: 1 }
  assert.deepEqual(present(usage.owners[0]).search, counts)
  assert.deepEqual(usage.search, {
    ...counts, knownFields: 1, averageMs: 18.5, p95SuccessMs: null, fields: [{ field: 'number', requests: 1 }],
  })
  assert.deepEqual(usage.operations.map(({ background, p95SuccessMs }) => [background, p95SuccessMs]), [[false, 10], [true, null]])
  assert.deepEqual(usage.errorCodes, [{ code: 14, requests: 1 }])
  assert.deepEqual(actions.map((_, index) => queryAt(actions, index).params), [[owner], [from, owner], [from, owner], [from, owner], [from, owner, owner], [from, owner], [from, owner], [from, owner, ...SEARCH_FIELDS]])
  for (const { sql } of actions.slice(1).map((_, i) => queryAt(actions, i + 1))) assert.match(sql, /AND l\.`status_code` NOT IN \(0, 1\)/)
  for (const { sql } of actions.map((_, i) => queryAt(actions, i))) assert.doesNotMatch(sql, /key_digest|device_key|nonce/)
  assert.match(queryAt(actions, -1).sql, /l\.`method` = 'StreamSearch'/)
  assert.match(queryAt(actions, -1).sql, /JSON_CONTAINS\(s\.`search_fields`, JSON_QUOTE\(f\.`field`\)\)/)
})

test('search audit persists only canonical fields and Boolean results for personal searches', async () => {
  const { actions, pool } = poolWithResponses([{}, {}, {}, {}])
  const repository = new OperationalRepository(pool)
  const search = { module: 'search', method: 'StreamSearch', accessKeyId: '12', durationMs: 8 }
  await repository.appendLog({ ...search, statusCode: 0, searchFields: ['mail', 'raw-private-sample', 'number', 'mail'], searchHadMatches: false })
  await repository.appendLog({ ...search, statusCode: 1, searchFields: ['number'], searchHadMatches: true })
  await repository.appendLog({ ...search, statusCode: 0, searchFields: ['no-such-field'], searchHadMatches: true })
  await repository.appendLog({ ...search, accessKeyId: undefined, statusCode: 0, searchFields: ['number'], searchHadMatches: true })
  assert.deepEqual(actions.map((_, index) => queryAt(actions, index).params), [
    ['12', 'search', 'StreamSearch', 0, 8, '["number","mail"]', 0],
    ['12', 'search', 'StreamSearch', 1, 8, '["number"]', null],
    ['12', 'search', 'StreamSearch', 0, 8],
    ['search', 'StreamSearch', 0, 8],
  ])
  assert.match(queryAt(actions, 0).sql, /`search_fields`, `search_had_matches`/)
  assert.doesNotMatch(JSON.stringify(actions), /raw-private-sample|no-such-field/)
})
