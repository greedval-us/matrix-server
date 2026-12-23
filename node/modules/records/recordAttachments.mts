import type { File__Output as Attachment } from '../../../.cache/proto/matrix/records/v1/File.ts'
import type { UploadChunk__Output as UploadFrame } from '../../../.cache/proto/matrix/records/v1/UploadChunk.ts'
import type { DownloadChunk } from '../../../.cache/proto/matrix/records/v1/DownloadChunk.ts'
import { ApplicationError, APPLICATION_ERROR_CODES as codes } from '../../core/errors.mts'
import { checkUploadCancellation, nextUploadFrame } from './uploadFrames.mts'

export interface AttachmentRepository {
  get(rowId: string): Promise<unknown>
  addFiles(rowId: string, files: Attachment[]): Promise<unknown>
  getFile(rowId: string, fileId: string): Promise<Attachment>
  removeFile(rowId: string, fileId: string): Promise<Attachment>
}

export interface AttachmentStorage {
  receiveUploads(source: AsyncIterable<UploadFrame>, options: { signal: AbortSignal }): Promise<Attachment[]>
  discard(files: Attachment[]): Promise<unknown>
  open(fileId: string): Promise<AsyncIterable<Buffer> & { destroy(): void }>
  remove(fileId: string): Promise<unknown>
}

const sizeMismatch = () => new ApplicationError(codes.INTERNAL, 'Stored attachment size mismatch')

async function* replay(header: UploadFrame, iterator: AsyncIterator<UploadFrame>, signal: AbortSignal) {
  yield header
  while (true) {
    const frame = await nextUploadFrame(iterator, signal)
    if (frame.done) return
    yield frame.value
  }
}

export class RecordAttachments {
  private readonly repository: AttachmentRepository
  private readonly storage: AttachmentStorage
  private readonly warn: (message: string) => void

  constructor(repository: AttachmentRepository, storage: AttachmentStorage, warn: (message: string) => void) {
    this.repository = repository
    this.storage = storage
    this.warn = warn
  }

  async upload(source: AsyncIterable<UploadFrame>, signal: AbortSignal) {
    const iterator = source[Symbol.asyncIterator]()
    const first = await nextUploadFrame(iterator, signal)
    if (first.done || !first.value?.header) {
      throw new ApplicationError(codes.INVALID_ARGUMENT, 'Upload must begin with a file header')
    }
    const rowId = first.value.header.row_id
    await this.repository.get(rowId)
    checkUploadCancellation(signal)
    const files = await this.storage.receiveUploads(replay(first.value, iterator, signal), { signal })
    if (signal.aborted) await this.discard(files)
    checkUploadCancellation(signal)
    try {
      await this.repository.addFiles(rowId, files)
      return { files }
    } catch (error) {
      // A read after a lost commit reply can still see the old row. Only an
      // explicit rollback confirmation permits removing these bytes.
      if (error && typeof error === 'object' && 'metadataRolledBack' in error && error.metadataRolledBack === true) {
        await this.discard(files)
      } else this.warn('[matrix:records] upload outcome requires metadata reconciliation')
      throw error
    }
  }

  private async discard(files: Attachment[]) {
    try { await this.storage.discard(files) }
    catch { this.warn('[matrix:records] could not clean unreferenced upload content') }
  }

  async *download(rowId: string, fileId: string, signal: AbortSignal): AsyncGenerator<DownloadChunk> {
    if (signal.aborted) return
    const file = await this.repository.getFile(rowId, fileId)
    if (signal.aborted) return
    const source = await this.storage.open(file.id)
    let closed = false
    const close = () => {
      if (closed) return
      closed = true
      source.destroy()
    }
    signal.addEventListener('abort', close, { once: true })
    try {
      if (signal.aborted) return
      yield { file }
      const expected = BigInt(file.size)
      let received = 0n
      for await (const chunk of source) {
        if (signal.aborted) return
        received += BigInt(chunk.length)
        if (received > expected) throw sizeMismatch()
        yield { data: chunk }
      }
      if (!signal.aborted && received !== expected) throw sizeMismatch()
    } finally {
      signal.removeEventListener('abort', close)
      close()
    }
  }

  async remove(rowId: string, fileId: string) {
    const file = await this.repository.removeFile(rowId, fileId)
    // Once detached, a cleanup failure must not resurrect the reference.
    try { await this.storage.remove(file.id) }
    catch { this.warn('[matrix:records] detached attachment content requires cleanup') }
    return { deleted: true }
  }
}
