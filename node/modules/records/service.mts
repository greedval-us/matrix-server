import type { EventEmitter } from 'node:events'
import type { DownloadChunk } from '../../../.cache/proto/matrix/records/v1/DownloadChunk.ts'
import type { FileReference__Output as Reference } from '../../../.cache/proto/matrix/records/v1/FileReference.ts'
import type { UploadChunk__Output as UploadFrame } from '../../../.cache/proto/matrix/records/v1/UploadChunk.ts'
import { sendStream, type StreamOutput } from '../../core/streams.mts'
import { RecordAttachments, type AttachmentRepository, type AttachmentStorage } from './recordAttachments.mts'

export type { Reference, UploadFrame }
export type Call = EventEmitter & { cancelled?: boolean; destroyed?: boolean }

export class RecordsService {
  private readonly attachments: RecordAttachments

  constructor(repository: AttachmentRepository, fileStore: AttachmentStorage,
    { warn = message => console.warn(message) }: { warn?: (message: string) => void } = {}) {
    this.attachments = new RecordAttachments(repository, fileStore, warn)
  }

  capabilities() {
    return { available: true, list: true, upload: true, download: true, remove: true,
      create: true, update: true, delete: true, column_filters: true, message: '' }
  }

  async upload(call: Call & AsyncIterable<UploadFrame>) {
    const controller = new AbortController()
    const cancel = () => controller.abort()
    call.once('cancelled', cancel)
    if (call.cancelled || call.destroyed) cancel()
    try { return await this.attachments.upload(call, controller.signal) }
    finally { call.off('cancelled', cancel) }
  }

  download(call: StreamOutput<DownloadChunk> & { request: Reference }) {
    const { row_id, file_id } = call.request
    return sendStream(call, ({ signal }) =>
      this.attachments.download(row_id, file_id, signal))
  }

  remove({ row_id, file_id }: Reference) {
    return this.attachments.remove(row_id, file_id)
  }
}
