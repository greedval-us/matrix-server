import assert from 'node:assert/strict'
import type { AttachmentRepository, AttachmentStorage } from '../node/modules/records/recordAttachments.mts'

const unexpected = () => assert.fail('Unexpected attachment operation')
export function repository(overrides: Partial<AttachmentRepository>): AttachmentRepository {
  return { get: unexpected, addFiles: unexpected, getFile: unexpected, removeFile: unexpected, ...overrides }
}
export function storage(overrides: Partial<AttachmentStorage>): AttachmentStorage {
  return { open: unexpected, discard: unexpected, receiveUploads: unexpected, remove: unexpected, ...overrides }
}
export const attachment = (size: string) => ({ id: 'file', size, mime_type: 'text/plain', name: 'file' })
