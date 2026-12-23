import { recordsClient } from './grpcClients.mts'
import { present } from './expectValue.mts'
import type { FileReference } from '../.cache/proto/matrix/records/v1/FileReference.ts'
import type { Files__Output } from '../.cache/proto/matrix/records/v1/Files.ts'
import type { UploadChunk } from '../.cache/proto/matrix/records/v1/UploadChunk.ts'
import type { ListRequest } from '../.cache/proto/matrix/records/v1/ListRequest.ts'
import type { Attachment, Values } from '../node/modules/records/repository.mts'
import { operational, unary as invoke, type Request, type Invokers } from './rpcFixture.mts'
import type { LogEntry } from '../node/core/audit.mts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import grpc from '@grpc/grpc-js'
import { createApplication } from '../node/application.mts'
import { readSettings } from '../node/config.mts'

type Row = { id: string; values: Values; files: Attachment[] }
type Page = { rows: Row[]; columns: { key: string; label: string; type: string; sortable: boolean }[]; total: string }
type Method = 'getCapabilities' | 'listRecords' | 'listFiles' | 'createRecord' | 'updateRecord' | 'deleteRecord' | 'removeFile'

async function fixture(t: import('node:test').TestContext, { appendLog = async () => {} }: { appendLog?: (entry: LogEntry) => void } = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), 'matrix-control-grpc-'))
  const rows = new Map<string, Row>(['1', '2'].map(id => [id, { id, values: { id, fio: `Имя ${id}` }, files: [] }]))
  const missing = () => Object.assign(new Error('Record not found'), { code: grpc.status.NOT_FOUND })
  const controlRepository = {
    async get(id: string) { if (!rows.has(id)) throw missing(); return structuredClone(present(rows.get(id))) },
    async listFiles(id: string) { return (await this.get(id)).files },
    async list(_request?: ListRequest): Promise<Page> { return { columns: [{ key: 'fio', label: 'ФИО', type: 'text', sortable: true }], rows: [...rows.values()], total: String(rows.size) } },
    async create(values: Values) { const row = { id: '3', values, files: [] }; rows.set('3', row); return row },
    async update(id: string, values: Values) { const row = await this.get(id); row.values = { ...row.values, ...values }; rows.set(id, row); return row },
    async delete(id: string) { const row = await this.get(id); if (row.files.length) throw Object.assign(new Error('Remove files first'), { code: 9 }); rows.delete(id); return { deleted: true } },
    async addFiles(id: string, files: Attachment[]) { if (!rows.has(id)) throw missing(); present(rows.get(id)).files.push(...files); return files },
    async getFile(id: string, fileId: string) { const row = await this.get(id); const file = row.files.find(file => file.id === fileId); if (!file) throw missing(); return file },
    async removeFile(id: string, fileId: string) { const file = await this.getFile(id, fileId); present(rows.get(id)).files = present(rows.get(id)).files.filter(item => item.id !== fileId); return file },
  }
  const settings = readSettings({ MATRIX_API_KEY: 'reader', MATRIX_ADMIN_API_KEY: 'admin', MATRIX_MODULES: 'records', MATRIX_MYSQL_HOST: 'mysql', MATRIX_MYSQL_USER: 'matrix', MATRIX_MYSQL_PASSWORD: 'db', MATRIX_RECORDS_FILE_DIR: directory })
  const app = await createApplication(settings, { repository: operational({ appendLog: async log => appendLog(log) }), controlRepository })
  const port = await new Promise((resolve, reject) => app.server.bindAsync('127.0.0.1:0', grpc.ServerCredentials.createInsecure(), (error, value) => error ? reject(error) : resolve(value)))
  const client = recordsClient(`127.0.0.1:${port}`)
  const metadata = (key: string) => { const result = new grpc.Metadata(); result.set('x-api-key', key); return result }
  const calls: Pick<Invokers, Method> = client
  const unary = <M extends Method>(method: M, request: Request<M>, key = 'reader') =>
    invoke(calls, method, request, metadata(key), 5000)
  const upload = (frames: UploadChunk[]) => new Promise<Files__Output>((resolve, reject) => {
    const call = client.uploadFiles(metadata('reader'), { deadline: Date.now() + 5000 }, (error, result) => error ? reject(error) : resolve(present(result)))
    for (const frame of frames) call.write(frame)
    call.end()
  })
  const download = (reference: FileReference) => client.downloadFile(reference, metadata('reader'), { deadline: Date.now() + 5000 })
  t.after(async () => { client.close(); await app.close(); await rm(directory, { recursive: true, force: true }) })
  return { unary, upload, download, directory, rows, controlRepository, client, metadata }
}

test('ListRecords audits client cancellation while the database is still reading', { timeout: 10000 }, async t => {
  const audit = Promise.withResolvers<LogEntry>()
  const started = Promise.withResolvers<void>()
  const read = Promise.withResolvers<Page>()
  const reply = Promise.withResolvers<grpc.ServiceError | null>()
  const { client, metadata, controlRepository } = await fixture(t, { appendLog: audit.resolve })
  controlRepository.list = () => {
    started.resolve()
    return read.promise
  }
  const call = client.listRecords({}, metadata('reader'), { deadline: Date.now() + 5000 }, error => reply.resolve(error))
  try {
    await started.promise
    call.cancel()
    assert.equal((await reply.promise)?.code, grpc.status.CANCELLED)
    const log = await audit.promise
    assert.equal(log.method, 'ListRecords')
    assert.equal(log.statusCode, grpc.status.CANCELLED)
  } finally {
    read.resolve({ rows: [], columns: [], total: '0' })
  }
})

test('control module advertises and authorizes CRUD for the current client key', async t => {
  const { unary, controlRepository } = await fixture(t)
  assert.equal((await unary('getCapabilities', {})).upload, true)
  const capabilities = await unary('getCapabilities', {})
  assert.equal(capabilities.create, true)
  assert.equal(capabilities.update, true)
  assert.equal(capabilities.delete, true)
  assert.equal(capabilities.column_filters, true)
  assert.equal(present((await unary('listRecords', { page: 1, page_size: 25 })).rows[0]).values.fio, 'Имя 1')
  const list = controlRepository.list
  controlRepository.list = request => {
    assert.deepEqual(request?.filters, { initiator: 'Отдел', location: 'В РФ' })
    return list()
  }
  await unary('listRecords', { query: 'Имя', filters: { initiator: 'Отдел', location: 'В РФ' } })
  await assert.rejects(unary('createRecord', { values: { fio: 'Новая запись' } }, 'invalid'), { code: grpc.status.UNAUTHENTICATED })
  const record = await unary('createRecord', { values: { fio: 'Новая запись' } })
  assert.equal(record.id, '3')
  assert.equal((await unary('updateRecord', { id: '3', values: { note: 'Примечание' } })).values.note, 'Примечание')
  assert.equal((await unary('deleteRecord', { id: '3' })).deleted, true)
})

test('UpdateRecord passes edit preconditions and exposes conflicts without changing the row', async t => {
  const { unary, controlRepository } = await fixture(t)
  const { ControlRepository } = await import('../node/modules/records/repository.mts')
  const connection: import('../node/modules/records/recordDatabase.mts').RecordConnection = {
    async commit() { assert.fail('Conflict must roll back') }, destroy() {},
    async beginTransaction() {}, async rollback() {}, release() {},
    async execute() { return [[{ id: '1', fio: 'new', files: [] }]] },
  }
  const repository = new ControlRepository({ getConnection: async () => connection, execute: async () => assert.fail('Expected a transaction') })
  controlRepository.update = repository.update.bind(repository)
  await assert.rejects(unary('updateRecord', { id: '1', values: { fio: 'draft' }, expected_values: { fio: 'old' } }),
    { code: grpc.status.ABORTED })
})

test('control attachments stream roundtrip and enforce row ownership and confirmed removal', async t => {
  const { unary, upload, download, directory } = await fixture(t)
  const payload = Buffer.from('Содержимое файла\n')
  const { files } = await upload([{ header: { row_id: '1', name: 'документ.txt', size: String(payload.length), mime_type: 'text/plain' } }, { data: payload }])
  assert.equal(files.length, 1)
  assert.equal(present((await unary('listRecords', {})).rows[0]?.files[0]).name, 'документ.txt')
  assert.deepEqual((await unary('listFiles', { id: '1' })).files, files)
  await assert.rejects(unary('listFiles', { id: '1' }, 'invalid'), { code: grpc.status.UNAUTHENTICATED })
  await assert.rejects(unary('listFiles', { id: '999' }), { code: grpc.status.NOT_FOUND })
  const chunks = []
  for await (const chunk of download({ row_id: '1', file_id: present(files[0]).id })) chunks.push(chunk)
  assert.equal(present(chunks[0]).file.id, present(files[0]).id)
  assert.deepEqual(Buffer.concat(chunks.slice(1).map(chunk => chunk.data)), payload)
  await assert.rejects(async () => { for await (const _ of download({ row_id: '2', file_id: present(files[0]).id })) {} }, { code: grpc.status.NOT_FOUND })
  await assert.rejects(unary('deleteRecord', { id: '1' }), { code: grpc.status.FAILED_PRECONDITION })
  assert.equal((await unary('removeFile', { row_id: '1', file_id: present(files[0]).id })).deleted, true)
  assert.equal(present((await unary('listRecords', {})).rows[0]).files.length, 0)
  assert.deepEqual(await readdir(directory), [])
})

test('a failed attachment batch publishes no metadata and cleans owned staged content', async t => {
  const { upload, rows, directory } = await fixture(t)
  await assert.rejects(upload([
    { header: { row_id: '1', name: 'one.txt', size: '1' } }, { data: Buffer.from('a') },
    { header: { row_id: '1', name: 'two.txt', size: '2' } }, { data: Buffer.from('b') },
  ]), { code: grpc.status.INVALID_ARGUMENT })
  assert.equal(present(rows.get('1')).files.length, 0)
  assert.deepEqual(await readdir(directory), [])
})

test('uncertain metadata commit never deletes content already referenced by MySQL', async t => {
  const { upload, download, rows, directory, controlRepository } = await fixture(t)
  controlRepository.addFiles = async (id, files) => {
    present(rows.get(id)).files.push(...files)
    throw Object.assign(new Error('Connection lost after commit'), { code: grpc.status.UNAVAILABLE })
  }
  await assert.rejects(upload([
    { header: { row_id: '1', name: 'committed.txt', size: '1' } }, { data: Buffer.from('a') },
  ]), { code: grpc.status.UNAVAILABLE })
  const file = present(rows.get('1')?.files[0])
  assert.equal((await readdir(directory)).length, 1)
  const data = []
  for await (const chunk of download({ row_id: '1', file_id: file.id })) if (chunk.data) data.push(chunk.data)
  assert.equal(Buffer.concat(data).toString(), 'a')
})

test('lost COMMIT response keeps bytes even when a fresh read still sees pre-commit metadata', async t => {
  const { upload, download, rows, directory, controlRepository } = await fixture(t)
  let completeCommit: (() => void) | undefined
  controlRepository.addFiles = async (id, files) => {
    completeCommit = () => present(rows.get(id)).files.push(...files)
    throw Object.assign(new Error('COMMIT response lost while server is still committing'), { code: grpc.status.UNAVAILABLE })
  }
  await assert.rejects(upload([
    { header: { row_id: '1', name: 'late-commit.txt', size: '1' } }, { data: Buffer.from('a') },
  ]), { code: grpc.status.UNAVAILABLE })
  assert.equal(present(rows.get('1')).files.length, 0)
  present(completeCommit)()
  assert.equal((await readdir(directory)).length, 1)
  const data = []
  for await (const chunk of download({ row_id: '1', file_id: present(rows.get('1')?.files[0]).id })) if (chunk.data) data.push(chunk.data)
  assert.equal(Buffer.concat(data).toString(), 'a')
})

test('a proven pre-COMMIT metadata rollback discards staged content instead of leaking rejected batches', async t => {
  const { upload, rows, directory, controlRepository } = await fixture(t)
  controlRepository.addFiles = async () => {
    throw Object.assign(new Error('Attachment cap reached and transaction rolled back'), { code: grpc.status.RESOURCE_EXHAUSTED, metadataRolledBack: true })
  }
  await assert.rejects(upload([
    { header: { row_id: '1', name: 'rejected.txt', size: '1' } }, { data: Buffer.from('a') },
  ]), { code: grpc.status.RESOURCE_EXHAUSTED })
  assert.equal(present(rows.get('1')).files.length, 0)
  assert.deepEqual(await readdir(directory), [])
})
