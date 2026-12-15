// @ts-check
import { sendStream } from '../../core/streams.mjs'
import { RecordAttachments } from './recordAttachments.mts'

/** @typedef {import('../../../.cache/proto/matrix/records/v1/FileReference.ts').FileReference__Output} Reference */
/** @typedef {import('../../../.cache/proto/matrix/records/v1/UploadChunk.ts').UploadChunk__Output} UploadFrame */
/** @typedef {import('node:events').EventEmitter & { cancelled?: boolean; destroyed?: boolean }} Call */

export class RecordsService {
  /**
   * @param {import('./recordAttachments.mts').AttachmentRepository} repository
   * @param {import('./recordAttachments.mts').AttachmentStorage} fileStore
   * @param {{ warn?: (message: string) => void }} [options]
   */
  constructor(repository, fileStore, { warn = message => console.warn(message) } = {}) {
    this.attachments = new RecordAttachments(repository, fileStore, warn)
  }

  capabilities() {
    return { available: true, list: true, upload: true, download: true, remove: true,
      create: true, update: true, delete: true, column_filters: true, message: '' }
  }

  /** @param {Call & AsyncIterable<UploadFrame>} call */
  async upload(call) {
    const controller = new AbortController()
    const cancel = () => controller.abort()
    call.once('cancelled', cancel)
    if (call.cancelled || call.destroyed) cancel()
    try { return await this.attachments.upload(call, controller.signal) }
    finally { call.off('cancelled', cancel) }
  }

  /** @param {Call & { request: Reference }} call */
  download(call) {
    const { row_id, file_id } = call.request
    return sendStream(call, (/** @type {{ signal: AbortSignal }} */ { signal }) =>
      this.attachments.download(row_id, file_id, signal))
  }

  /** @param {Reference} request */
  remove({ row_id, file_id }) {
    return this.attachments.remove(row_id, file_id)
  }
}
