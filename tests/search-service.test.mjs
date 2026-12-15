import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import grpc from '@grpc/grpc-js'
import { SearchService } from '../node/modules/search/search.mjs'
import { MatrixSearchService } from '../node/service.mjs'
import { ManticoreError } from '../node/modules/search/manticore.mjs'

const settings = { apiKey: 'reader', maxConcurrentSearches: 1, searchPageSize: 2 }
const database = { search: { name_table: 'source_7' } }
const status = { indexedShards: 1, totalShards: 1, partial: false }
const hit = (id, databaseId = 7) => ({ _id: ((BigInt(databaseId) << 32n) + BigInt(id)).toString(), _source: { payload: { number: '79991234567', fio: 'Имя' } } })
const dependencies = {
  readCatalog: async () => ({ byId: new Map([[7, database]]) }),
  readStatus: async () => status,
}
const collect = async iterable => { const items = []; for await (const item of iterable) items.push(item); return items }

test('search use case emits sources, all pages, suggestions and counters without a gRPC call', async () => {
  const manticore = { async *searchAll(expression, size) {
    assert.match(expression, /79991234567/)
    assert.equal(size, 2)
    yield { hits: [hit(1), hit(2)], total: 3, complete: true, tookMs: 1 }
    yield { hits: [hit(3)], total: 3, complete: true, tookMs: 2 }
  } }
  const service = new SearchService(settings, { ...dependencies, manticore })
  const messages = await collect(service.search({ number: '79991234567' }))
  assert.equal(messages.filter(item => item.object_data_base).length, 1)
  assert.deepEqual(messages.filter(item => item.object_data).map(item => item.object_data.fields.id), ['1', '2', '3'])
  assert.deepEqual(messages.at(-2), { object_add_search: { item: [{ key: 'fio', value: 'Имя' }] } })
  assert.deepEqual(messages.at(-1).meta, { total_hits: '3', returned_hits: '3', indexed_shards: 1, total_shards: 1, partial: false, took_ms: 3 })
  assert.equal(service.capacity.active, 0)
})

test('suggestions retain the first 50 unique values across pages without limiting the records', async () => {
  const rows = Array.from({ length: 55 }, (_, index) => {
    const row = hit(index + 1)
    row._source.payload.fio = 'Имя ' + index
    return row
  })
  const service = new SearchService(settings, {
    ...dependencies,
    manticore: { async *searchAll() {
      yield { hits: rows.slice(0, 30), total: 56, complete: true, tookMs: 1 }
      yield { hits: rows.slice(29), total: 56, complete: true, tookMs: 1 }
    } },
  })
  const messages = await collect(service.search({ number: '79991234567' }))
  assert.deepEqual(messages.at(-2).object_add_search.item,
    Array.from({ length: 50 }, (_, index) => ({ key: 'fio', value: 'Имя ' + index })))
  assert.equal(messages.at(-1).meta.returned_hits, '56')
})

test('cancelling during source lookup skips labels and releases the search slot', async () => {
  const controller = new AbortController()
  let labelReads = 0
  const service = new SearchService(settings, {
    ...dependencies,
    readSourceMetadata: async () => { controller.abort(); return [] },
    readFieldLabels: async () => { labelReads++; return [] },
    manticore: { async *searchAll() { yield { hits: [hit(1)], total: 1, tookMs: 1 } } },
  })
  const messages = await collect(service.search({ number: '79991234567' }, { signal: controller.signal }))
  assert.deepEqual(messages, [])
  assert.equal(labelReads, 0)
  assert.equal(service.capacity.active, 0)
})

test('source descriptions and labels are emitted once per search and never applied to renamed tables', async () => {
  const calls = []
  let labels = 0
  const service = new SearchService(settings, {
    ...dependencies,
    readCatalog: async () => ({ byId: new Map([[7, database], [8, { search: { name_table: 'source_8' } }]]) }),
    readSourceMetadata: async ids => {
      calls.push(ids)
      return [{ id: '7', name_table: 'old', name: 'ignored' }, { id: 8, name_table: 'source_8', name: 'current' }]
    },
    readFieldLabels: async () => { labels++; return [{ field_key: 'fio', label: 'Имя' }] },
    manticore: { async *searchAll() {
      yield { hits: [hit(1), hit(2)], total: 4, tookMs: 1 }
      yield { hits: [hit(3), hit(4, 8)], total: 4, tookMs: 1 }
    } },
  })
  for (let index = 0; index < 2; index++) {
    const messages = await collect(service.search({ number: '79991234567' }))
    assert.deepEqual(messages.filter(item => item.object_data_base), [
      { object_data_base: database.search, field_labels: { fio: 'Имя' } },
      { object_data_base: { name_table: 'source_8', name: 'current', info: '' } },
    ])
  }
  assert.deepEqual(calls, [[7], [8], [7], [8]])
  assert.equal(labels, 2)
})

test('search keeps published descriptions when operational MySQL is unavailable', async () => {
  const published = { name_table: 'source_7', name: 'Опубликованное название', info: 'Описание' }
  const other = { name_table: 'source_8', name: 'Другой источник' }
  const calls = []
  const service = new SearchService(settings, {
    ...dependencies,
    readCatalog: async () => ({ byId: new Map([[7, { search: published }], [8, { search: other }]]) }),
    readSourceMetadata: async ids => {
      calls.push(ids)
      throw Object.assign(new Error('MySQL unavailable'), { code: grpc.status.UNAVAILABLE })
    },
    manticore: { async *searchAll() {
      yield { hits: [hit(1)], total: 2, tookMs: 1 }
      yield { hits: [hit(2, 8)], total: 2, tookMs: 1 }
    } },
  })
  const messages = await collect(service.search({ number: '79991234567' }))
  assert.deepEqual(calls, [[7]])
  assert.deepEqual(messages.filter(item => item.object_data_base).map(item => item.object_data_base), [published, other])
  assert.deepEqual(messages.filter(item => item.object_data).map(item => item.object_data.source_name), ['source_7', 'source_8'])
  assert.equal(messages.at(-1).meta.returned_hits, '2')
})

test('search metadata and audit agree on whether results are complete', async () => {
  const cases = [
    { hits: [hit(1)], total: 1, complete: true, outcome: [true] },
    { hits: [], total: 0, complete: true, outcome: [false] },
    { hits: [], total: 0, complete: false, outcome: [] },
    { hits: [], total: 0, complete: undefined, outcome: [] },
    { hits: [hit(1)], total: 2, complete: true, outcome: [] },
    { hits: [hit(1)], total: 1, complete: true, partial: true, outcome: [] },
  ]
  for (const { hits, total, complete, partial = false, outcome } of cases) {
    const service = new SearchService(settings, {
      ...dependencies, readStatus: async () => ({ ...status, partial }),
      manticore: { async *searchAll() { yield { hits, total, complete, tookMs: 1 } } },
    })
    const fields = []
    const matches = []
    const messages = await collect(service.search({ mail: 'synthetic@example.invalid', number: '79991234567', unknown: 'private' }, {
      onSearchFields: names => fields.push(names), onSearchComplete: hadMatches => matches.push(hadMatches),
    }))
    assert.deepEqual(fields, [['number', 'mail']])
    assert.deepEqual(matches, outcome)
    assert.equal(messages.at(-1).meta.partial, outcome.length === 0)
  }
})

test('scroll totals can decrease after the first page without invalidating a complete search', async () => {
  const service = new SearchService(settings, {
    ...dependencies,
    manticore: { async *searchAll() {
      yield { hits: [hit(1), hit(2)], total: 3, complete: true, tookMs: 1 }
      yield { hits: [hit(3)], total: 1, complete: true, tookMs: 1 }
    } },
  })
  const messages = await collect(service.search({ number: '79991234567' }))
  assert.equal(messages.at(-1).meta.total_hits, '3')
  assert.equal(messages.at(-1).meta.partial, false)
})

test('a later confirmed page cannot hide an earlier incomplete page', async () => {
  const service = new SearchService(settings, {
    ...dependencies,
    manticore: { async *searchAll() {
      yield { hits: [hit(1)], total: 2, complete: false, tookMs: 1 }
      yield { hits: [hit(2)], total: 2, complete: true, tookMs: 2 }
    } },
  })
  const messages = await collect(service.search({ number: '79991234567' }, {
    onSearchComplete: () => assert.fail('partial results cannot confirm a match'),
  }))
  assert.equal(messages.at(-1).meta.partial, true)
  assert.equal(messages.at(-1).meta.returned_hits, '2')
})

test('cancelling even after yielding final meta does not create a completed audit outcome', async () => {
  const controller = new AbortController()
  const service = new SearchService(settings, {
    ...dependencies,
    manticore: { async *searchAll() { yield { hits: [], total: 0, complete: true, tookMs: 1 } } },
  })
  const iterator = service.search({ number: '79991234567' }, {
    signal: controller.signal, onSearchComplete: () => assert.fail('cancelled search marked completed'),
  })
  assert.equal((await iterator.next()).value.meta.returned_hits, '0')
  controller.abort()
  assert.equal((await iterator.next()).done, true)
})

test('short phone prefixes stream all matches to a large-result client', async () => {
  const service = new SearchService({ ...settings, manticoreTable: 'matrix_records' }, {
    ...dependencies,
    readPrefixShards: async () => ({ status, tables: ['matrix_row_0001', 'matrix_row_0002'] }),
    manticore: { async *searchBroad(expression, size, { tables }) {
      assert.equal(expression, '(@number "7978*")')
      assert.equal(size, 2)
      assert.deepEqual(tables, ['matrix_row_0001', 'matrix_row_0002'])
      yield { hits: [], tookMs: 1 }
      yield { hits: [hit(1), hit(2)], tookMs: 2 }
      yield { hits: [hit(3)], tookMs: 3 }
    } },
  })
  await assert.rejects(collect(service.search({ number: '7978%' })), { code: grpc.status.FAILED_PRECONDITION })
  const observed = []
  const result = await collect(service.search({ number: '7978%', supports_large_results: true }, {
    onSearchFields: fields => observed.push(fields), onSearchComplete: matches => observed.push(matches),
  }))
  assert.deepEqual(result.filter(row => row.object_data).map(row => row.object_data.fields.id), ['1', '2', '3'])
  assert.equal(result.at(-1).meta.total_hits, '3')
  assert.equal(result.at(-1).meta.returned_hits, '3')
  assert.equal(result.at(-1).meta.took_ms, 6)
  assert.equal(result.at(-1).meta.partial, false)
  assert.deepEqual(observed, [['number'], true])
  assert.equal(service.capacity.active, 0)
})

test('capacity spans lazy consumption and is released when a consumer stops early', async () => {
  let released = false
  const manticore = { async *searchAll() {
    try { yield { hits: [hit(1)], total: 1, tookMs: 1 } }
    finally { released = true }
  } }
  const service = new SearchService(settings, { ...dependencies, manticore })
  const first = service.search({ number: '79991234567' })
  await first.next()
  await assert.rejects(collect(service.search({ number: '79991234567' })), { code: grpc.status.RESOURCE_EXHAUSTED })
  await first.return()
  assert.equal(released, true)
  assert.equal(service.capacity.active, 0)
  assert.equal((await collect(service.search({ number: '79991234567' }))).at(-1).meta.returned_hits, '1')
})

test('query and dependency errors are classified and cancellation releases capacity', async () => {
  const controller = new AbortController()
  const service = new SearchService(settings, {
    ...dependencies,
    manticore: { async *searchAll(_query, _size, { signal }) {
      assert.equal(signal, controller.signal)
      throw new ManticoreError('private dependency detail')
    } },
  })
  await assert.rejects(collect(service.search({ number: '12%' })), { code: grpc.status.INVALID_ARGUMENT })
  await assert.rejects(collect(service.search({ number: '79991234567' }, { signal: controller.signal })), { code: grpc.status.UNAVAILABLE })
  assert.equal(service.capacity.active, 0)
  controller.abort()
  assert.deepEqual(await collect(service.search({ number: '79991234567' }, { signal: controller.signal })), [])
})

test('legacy search adapter keeps shared-key authorization and sanitizes dependency failures', async () => {
  const service = new MatrixSearchService(settings, { ...dependencies,
    manticore: { async *searchAll() { throw new ManticoreError('private dependency detail') } },
  })
  const call = key => Object.assign(new EventEmitter(), {
    request: { number: '79991234567' },
    metadata: { get: () => [key] },
    write() { assert.fail('failed search wrote a result') },
    end() { assert.fail('failed search ended successfully') },
  })
  for (const [key, code] of [['wrong', grpc.status.UNAUTHENTICATED], ['reader', grpc.status.UNAVAILABLE]]) {
    const stream = call(key)
    const errors = []
    stream.on('error', error => errors.push(error))
    await service.streamSearch(stream)
    assert.equal(errors.length, 1)
    assert.equal(errors[0].code, code)
    assert.ok(!errors[0].message.includes('private'))
  }
})

test('legacy index-status callbacks and catalog streams preserve their public responses', async () => {
  const service = new MatrixSearchService(settings, { ...dependencies,
    readStatus: async () => ({ ...status, status: 'completed', currentShard: -1, progressPercent: 100, updatedAt: 'now' }),
    readCatalog: async () => ({ databases: [{ list: { name: 'Источник' } }] }),
  })
  const metadata = { get: () => ['reader'] }
  const response = await new Promise((resolve, reject) => service.getIndexStatus({ request: {}, metadata },
    (error, value) => error ? reject(error) : resolve(value)))
  assert.deepEqual(response, { status: 'completed', indexed_shards: 1, total_shards: 1, current_shard: -1, progress_percent: 100, updated_at: 'now' })
  const items = []
  let ended = false
  const call = Object.assign(new EventEmitter(), {
    metadata, request: {},
    write(value) { items.push(value); return true },
    end() { ended = true },
  })
  await service.streamDatabaseAll(call)
  assert.deepEqual(items, [{ name: 'Источник' }])
  assert.equal(ended, true)
})
