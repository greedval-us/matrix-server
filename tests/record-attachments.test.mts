import { attachment, repository, storage } from './attachmentFixture.mts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { getEventListeners } from 'node:events'
import { RecordAttachments } from '../node/modules/records/recordAttachments.mts'
import { ApplicationError, APPLICATION_ERROR_CODES as codes, toRpcError } from '../node/core/errors.mts'

async function* frames() { yield { header: { row_id: '1', name: 'file', mime_type: 'text/plain', size: '0' } } }

test('aborting a stalled upload header releases the cancellation listener', async () => {
  const controller = new AbortController()
  const service = new RecordAttachments(repository({}), storage({}), assert.fail)
  const source = { [Symbol.asyncIterator]() { return this }, next: () => new Promise<never>(() => {}) }
  const pending = service.upload(source, controller.signal)
  controller.abort()
  await assert.rejects(pending, { code: codes.CANCELLED })
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
})

test('cancellation after staging discards the batch before publishing metadata', async () => {
  const controller = new AbortController()
  const discarded: ReturnType<typeof attachment>[][] = []
  const files = [attachment('0')]
  const service = new RecordAttachments(repository({ get: async () => {}, addFiles: () => assert.fail() }), storage({
    receiveUploads: async () => { controller.abort(); return files },
    discard: async batch => discarded.push(batch),
  }), assert.fail)
  await assert.rejects(service.upload(frames(), controller.signal), { code: codes.CANCELLED })
  assert.deepEqual(discarded, [files])
})

test('a disconnect while waiting on a file read releases the source exactly once', async () => {
  const controller = new AbortController()
  const read = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  let closes = 0
  const source = {
    async *[Symbol.asyncIterator]() { started.resolve(); await read.promise },
    destroy() { closes++; read.resolve() },
  }
  const service = new RecordAttachments(repository({ getFile: async () => attachment('10') }),
    storage({ open: async () => source }), assert.fail)
  const stream = service.download('1', 'file', controller.signal)
  await stream.next()
  const pending = stream.next()
  await started.promise
  controller.abort()
  assert.equal((await pending).done, true)
  assert.equal(closes, 1)
})

test('only application conflicts expose their message and internal fields stay private', () => {
  const conflict = Object.assign(new ApplicationError(codes.ABORTED, 'Record changed'), { metadataRolledBack: true })
  const mapped = toRpcError(conflict)
  assert.equal(mapped.code, codes.ABORTED)
  assert.equal(mapped.message, conflict.message)
  assert.equal(Object.hasOwn(mapped, 'metadataRolledBack'), false)
  const unexpected = toRpcError({ code: codes.ABORTED, message: 'private dependency details' })
  assert.equal(unexpected.code, codes.INTERNAL)
  assert.equal(unexpected.message, 'Request failed')
})
