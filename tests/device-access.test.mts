import { searchClient, listeningPort } from './grpcClients.mts'
import { present } from './expectValue.mts'
import type { KeyObject } from 'node:crypto'
import type { IndexStatusResponse__Output } from '../.cache/proto/base_search/IndexStatusResponse.ts'
import type { SearchRequest } from '../.cache/proto/base_search/SearchRequest.ts'
import { unaryCall, searchCall } from './serverCalls.mts'
import { mysqlPool } from './sqlFixture.mts'
import type { LogEntry } from '../node/core/audit.mts'
import { operational } from './rpcFixture.mts'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import grpc from '@grpc/grpc-js'
import { createApplication } from '../node/application.mts'
import { createAuthorizer } from '../node/core/auth.mts'
import { createRpcHandlers } from '../node/core/rpc.mts'
import { readSettings } from '../node/config.mts'
import { DeviceAccessRepository } from '../node/infrastructure/mysql/device-access.mts'

const rpcPath = '/base_search.BaseSearches/GetIndexStatus'
const clock = 1_800_000_000_000
const apiKey = `mxk_${randomBytes(32).toString('base64url')}`

function signedCall(identity: { publicKey: KeyObject; privateKey: KeyObject }, { path = rpcPath, time = String(clock), nonce = randomBytes(16).toString('base64url') } = {}) {
  const digest = createHash('sha256').update(apiKey).digest('hex')
  const payload = Buffer.from(['matrix-device-v1', path, digest, time, nonce].join('\n'))
  const metadata = new grpc.Metadata()
  metadata.set('x-api-key', apiKey)
  metadata.set('x-matrix-device-key', identity.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url'))
  metadata.set('x-matrix-device-time', time)
  metadata.set('x-matrix-device-nonce', nonce)
  metadata.set('x-matrix-device-signature', sign(null, payload, identity.privateKey).toString('base64url'))
  return { metadata, getPath: () => path }
}

const authRejected = { code: grpc.status.UNAUTHENTICATED }

test('device mode requires TLS and MySQL but does not require a shared user key', () => {
  const environment = { MATRIX_AUTH_MODE: 'device', MATRIX_GRPC_TLS_CERT: 'server.crt', MATRIX_GRPC_TLS_KEY: 'server.key' }
  assert.throws(() => readSettings(environment), /MySQL/)
  const mysql = { MATRIX_MYSQL_HOST: 'mysql', MATRIX_MYSQL_USER: 'matrix', MATRIX_MYSQL_PASSWORD: 'example' }
  assert.throws(() => readSettings({ ...mysql, MATRIX_AUTH_MODE: 'device' }), /TLS/)
  assert.equal(readSettings({ ...environment, ...mysql }).authMode, 'device')
  assert.throws(() => readSettings({ MATRIX_AUTH_MODE: 'unknown', MATRIX_API_KEY: 'reader' }), /MATRIX_AUTH_MODE/)
})

test('valid Ed25519 metadata identifies the key and passes canonical bytes and expiry to storage', async () => {
  const identity = generateKeyPairSync('ed25519')
  const nonce = randomBytes(16).toString('base64url')
  const authorize = createAuthorizer({ authMode: 'device', apiKey: 'legacy', adminApiKey: 'admin' }, {
    now: () => clock,
    deviceRepository: { authorize: async claim => {
      assert.deepEqual(claim.keyDigest, createHash('sha256').update(apiKey).digest())
      assert.deepEqual(claim.deviceKey, identity.publicKey.export({ format: 'der', type: 'spki' }))
      assert.deepEqual(claim.nonce, Buffer.from(nonce, 'base64url'))
      assert.equal(claim.now, clock)
      assert.equal(claim.expiresAt, clock + 120_000)
      return '12'
    } },
  })
  assert.deepEqual(await authorize(signedCall(identity, { nonce })), { accessKeyId: '12' })
})

test('device mode rejects legacy, expired, altered-method and ambiguous proofs before storage', async () => {
  const identity = generateKeyPairSync('ed25519')
  let claims = 0
  const authorize = createAuthorizer({ authMode: 'device', apiKey: 'legacy', adminApiKey: 'admin' }, {
    now: () => clock,
    deviceRepository: { authorize: async () => { claims++; return '12' } },
  })
  const shared = new grpc.Metadata(); shared.set('x-api-key', 'legacy')
  await assert.rejects(authorize({ metadata: shared }), authRejected)
  await assert.rejects(authorize(signedCall(identity, { time: String(clock - 120_001) })), authRejected)
  const call = signedCall(identity)
  await assert.rejects(authorize({ ...call, getPath: () => '/base_search.BaseSearches/StreamSearch' }), authRejected)
  call.metadata.add('x-matrix-device-time', String(clock))
  await assert.rejects(authorize(call), authRejected)
  assert.equal(claims, 0)

  const admin = new grpc.Metadata(); admin.set('x-api-key', 'admin')
  assert.equal(await authorize({ metadata: admin }, 'admin'), undefined)
  await assert.rejects(authorize({ metadata: admin }), authRejected)
})

test('a revoked, already-bound or replayed key rejected by storage is unauthenticated', async () => {
  const authorize = createAuthorizer({ authMode: 'device' }, {
    now: () => clock,
    deviceRepository: { authorize: async () => null },
  })
  await assert.rejects(authorize(signedCall(generateKeyPairSync('ed25519'))), authRejected)
})

test('a verified attempt from a different device is attributed to the key without exposing its ID', async () => {
  const identity = generateKeyPairSync('ed25519')
  const boundKey = generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' })
  const logs: LogEntry[] = []
  const connection = {
    beginTransaction: async () => {},
    execute: async () => [[{ id: '12', device_key: boundKey }]],
    rollback: async () => {},
    release: () => {},
  }
  const deviceRepository = new DeviceAccessRepository(mysqlPool({ getConnection: async () => connection }), { now: () => clock })
  const authorize = createAuthorizer({ authMode: 'device' }, { deviceRepository, now: () => clock })
  const handlers = createRpcHandlers({ authorize, audit: { record: log => logs.push(log) } })
  const unexpectedHandler = () => assert.fail('denied request reached the handler')
  const checkError = (error: unknown) => {
    assert.ok(error instanceof Error && 'code' in error)
    assert.equal(error.code, grpc.status.PERMISSION_DENIED)
    assert.equal(error.message, 'API key is already bound to another device')
    assert.equal('accessKeyId' in error, false)
  }

  await handlers.unary('search', 'GetIndexStatus', unexpectedHandler)(unaryCall({}, signedCall(identity)), checkError)
  const stream = searchCall(signedCall(identity, { path: '/base_search.BaseSearches/StreamSearch' }))
  stream.on('error', checkError)
  await handlers.stream('search', 'StreamSearch', unexpectedHandler)(stream)

  assert.deepEqual(logs.map(({ method, statusCode, accessKeyId }) => ({ method, statusCode, accessKeyId })), [
    { method: 'GetIndexStatus', statusCode: grpc.status.PERMISSION_DENIED, accessKeyId: '12' },
    { method: 'StreamSearch', statusCode: grpc.status.PERMISSION_DENIED, accessKeyId: '12' },
  ])
  assert.ok(!JSON.stringify(logs).includes(apiKey))
})

test('registered gRPC search uses the device identity for its audit entry', async t => {
  const logs: LogEntry[] = []
  const settings = readSettings({
    MATRIX_AUTH_MODE: 'device', MATRIX_MODULES: 'search',
    MATRIX_MYSQL_HOST: 'mysql', MATRIX_MYSQL_USER: 'matrix', MATRIX_MYSQL_PASSWORD: 'example',
    MATRIX_GRPC_TLS_CERT: 'server.crt', MATRIX_GRPC_TLS_KEY: 'server.key',
  })
  const app = await createApplication(settings, {
    repository: operational({ appendLog: async value => { logs.push(value) } }),
    deviceRepository: { authorize: async () => '12' },
  })
  t.after(() => app.close())
  const port = await new Promise((resolve, reject) => {
    app.server.bindAsync('127.0.0.1:0', grpc.ServerCredentials.createInsecure(), (error, value) => error ? reject(error) : resolve(value))
  })
  const client = searchClient(`127.0.0.1:${port}`, true)
  t.after(() => client.close())
  const identity = generateKeyPairSync('ed25519')
  const metadata = signedCall(identity, { time: String(Date.now()) }).metadata
  const status = await new Promise<IndexStatusResponse__Output>((resolve, reject) => {
    client.getIndexStatus({}, metadata, { deadline: Date.now() + 3000 }, (error, value) => error ? reject(error) : resolve(present(value)))
  })
  assert.equal(status.status, 'not_started')
  client.close()
  await app.close()
  assert.equal(logs.length, 1)
  assert.equal(present(logs[0]).module, 'search')
  assert.equal(present(logs[0]).method, 'GetIndexStatus')
  assert.equal(present(logs[0]).statusCode, grpc.status.OK)
  assert.equal(present(logs[0]).accessKeyId, '12')
  assert.ok(!JSON.stringify(logs).includes(apiKey))
})

test('personal gRPC searches audit fields and completed outcomes without logging request or result contents', async t => {
  const logs: LogEntry[] = []
  const directory = await mkdtemp(path.join(tmpdir(), 'matrix-search-audit-'))
  const catalog = path.join(directory, 'catalog.json')
  const state = path.join(directory, 'state.json')
  const databaseId = 7
  const privateValue = 'synthetic-private-value'
  await writeFile(catalog, JSON.stringify({ databases: [{ id: databaseId, name_table: 'test_source' }] }))
  await writeFile(state, JSON.stringify({ status: 'completed', total_shards: 1, completed_shards: [0] }))
  const hit = { _id: ((BigInt(databaseId) << 32n) + 1n).toString(), _source: { payload: { about: 'synthetic-private-result' } } }
  const responses = [
    { hits: { total: 1, total_relation: 'eq', hits: [hit] } },
    { hits: { total: 0, total_relation: 'eq', hits: [] } },
    { warning: { reason: 'test timeout' }, hits: { total: 0, total_relation: 'eq', hits: [] } },
    { error: privateValue },
  ]
  const upstream = createServer((request, response) => {
    request.resume()
    response.end(JSON.stringify(responses.shift()))
  })
  upstream.listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  t.after(async () => {
    upstream.closeAllConnections()
    await new Promise(resolve => upstream.close(resolve))
    await rm(directory, { recursive: true, force: true })
  })
  const settings = readSettings({
    MATRIX_AUTH_MODE: 'device', MATRIX_MODULES: 'search',
    MATRIX_MYSQL_HOST: 'mysql', MATRIX_MYSQL_USER: 'matrix', MATRIX_MYSQL_PASSWORD: 'example',
    MATRIX_GRPC_TLS_CERT: 'server.crt', MATRIX_GRPC_TLS_KEY: 'server.key',
    MANTICORE_URL: `http://127.0.0.1:${listeningPort(upstream)}`,
    MATRIX_DATABASE_CATALOG: catalog, MANTICORE_INDEX_STATE: state,
  })
  const app = await createApplication(settings, {
    repository: operational({ appendLog: async value => { logs.push(value) } }),
    deviceRepository: { authorize: async () => '12' },
  })
  t.after(() => app.close())
  const port = await new Promise((resolve, reject) => {
    app.server.bindAsync('127.0.0.1:0', grpc.ServerCredentials.createInsecure(), (error, value) => error ? reject(error) : resolve(value))
  })
  const client = searchClient(`127.0.0.1:${port}`, true)
  t.after(() => client.close())
  const identity = generateKeyPairSync('ed25519')
  async function search(request: SearchRequest) {
    const { metadata } = signedCall(identity, { path: '/base_search.BaseSearches/StreamSearch', time: String(Date.now()) })
    const call = client.streamSearch(request, metadata, { deadline: Date.now() + 3000 })
    for await (const _message of call) { /* Drain the stream to its terminal status. */ }
  }
  await search({ fio: privateValue, number: '79991234567' })
  await search({ ...{ email: privateValue }, mail: 'synthetic@example.invalid' })
  await search({ fio: privateValue })
  await assert.rejects(search({ fio: privateValue }), { code: grpc.status.UNAVAILABLE })
  client.close()
  await app.close()
  assert.deepEqual(logs.map(({ statusCode, accessKeyId, searchFields, searchHadMatches }) =>
    [statusCode, accessKeyId, searchFields, searchHadMatches]), [
    [grpc.status.OK, '12', ['number', 'fio'], true],
    [grpc.status.OK, '12', ['mail'], false],
    [grpc.status.OK, '12', ['fio'], undefined],
    [grpc.status.UNAVAILABLE, '12', ['fio'], undefined],
  ])
  assert.doesNotMatch(JSON.stringify(logs), /synthetic|79991234567|test timeout/u)
})

test('a cancelled unary request is not executed after delayed device authorization', async () => {
  const { promise: authorization, resolve: resolveAuthorization } = Promise.withResolvers<{ accessKeyId: string }>()
  const logs: LogEntry[] = []
  const handlers = createRpcHandlers({ authorize: () => authorization, audit: { record: log => logs.push(log) } })
  const handler = handlers.unary('records', 'DeleteRecord', () => assert.fail('cancelled request reached the handler'))
  const call = unaryCall({ id: '1' })
  let responded = false
  const pending = handler(call, () => { responded = true })
  call.cancelled = true
  resolveAuthorization({ accessKeyId: '12' })
  await pending
  assert.equal(responded, false)
  assert.equal(present(logs[0]).statusCode, grpc.status.CANCELLED)
  assert.equal(present(logs[0]).accessKeyId, '12')
})

for (const outcome of ['success', 'failure']) {
  test(`unary cancellation wins over late handler ${outcome} and is attributed once`, async () => {
    const logs: LogEntry[] = []
    const handlers = createRpcHandlers({ authorize: async () => ({ accessKeyId: '12' }), audit: { record: log => logs.push(log) } })
    const started = Promise.withResolvers<void>()
    const pendingRead = Promise.withResolvers<{ rows: [] }>()
    const handler = handlers.unary('records', 'ListRecords', () => {
      started.resolve()
      return pendingRead.promise
    })
    const call = unaryCall({ query: '', page: 0, page_size: 0, sort_key: '', sort_direction: '', filters: {}, omit_files: false })
    const replies: unknown[][] = []
    const pending = handler(call, (...args) => replies.push(args))
    await started.promise
    call.cancelled = true
    call.emit('cancelled')
    if (outcome === 'success') pendingRead.resolve({ rows: [] })
    else pendingRead.reject(new Error('late failure'))
    await pending
    assert.deepEqual(replies, [])
    assert.deepEqual(logs.map(({ statusCode, accessKeyId }) => [statusCode, accessKeyId]), [[grpc.status.CANCELLED, '12']])
    assert.equal(call.listenerCount('cancelled'), 0)
  })
}

test('a search cancelled during personal authorization records one attributed cancellation', async () => {
  const { promise: authorization, resolve: resolveAuthorization } = Promise.withResolvers<{ accessKeyId: string }>()
  const logs: LogEntry[] = []
  const handlers = createRpcHandlers({ authorize: () => authorization, audit: { record: log => logs.push(log) } })
  const handler = handlers.stream('search', 'StreamSearch', () => assert.fail('cancelled request reached the handler'))
  const call = searchCall({}, '70000000001')
  const pending = handler(call)
  call.cancelled = true
  call.emit('cancelled')
  resolveAuthorization({ accessKeyId: '12' })
  await pending
  call.emit('close')
  assert.deepEqual(logs.map(({ statusCode, accessKeyId, searchHadMatches, searchFields }) =>
    [statusCode, accessKeyId, searchHadMatches, searchFields]), [[grpc.status.CANCELLED, '12', undefined, undefined]])
})

test('stream audit discards an observed search outcome when the transport cancels', async () => {
  const logs: LogEntry[] = []
  const handlers = createRpcHandlers({ authorize: async () => ({ accessKeyId: '12' }), audit: { record: log => logs.push(log) } })
  const handler = handlers.stream('search', 'StreamSearch', async (call, observers) => {
    assert.ok(observers)
    const { onSearchFields, onSearchComplete } = observers
    onSearchFields(['number'])
    onSearchComplete(true)
    call.emit('cancelled')
    call.emit('finish')
  })
  await handler(searchCall())
  assert.equal(logs.length, 1)
  assert.equal(present(logs[0]).statusCode, grpc.status.CANCELLED)
  assert.deepEqual(present(logs[0]).searchFields, ['number'])
  assert.equal(Object.hasOwn(present(logs[0]), 'searchHadMatches'), false)
})
