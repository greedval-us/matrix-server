// @ts-check
import { constants } from 'node:fs'
import { lstat, mkdir, open, unlink } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { ApplicationError, APPLICATION_ERROR_CODES as codes } from '../../core/errors.mjs'
import { CHUNK_BYTES, UploadBatch } from './uploadBatch.mts'
import { checkUploadCancellation, nextUploadFrame } from './uploadFrames.mts'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

/** @param {string} message */
const invalid = (message) => new ApplicationError(codes.INVALID_ARGUMENT, message)
/** @param {unknown} error */
const unavailable = (error) => error instanceof ApplicationError
  ? error : new ApplicationError(codes.INTERNAL, 'File storage operation failed')

/** @param {unknown} value */
function fileId(value) {
  if (typeof value !== 'string' || !UUID.test(value)) throw invalid('Invalid file ID')
  return value.toLowerCase()
}

/** @param {import('node:fs/promises').FileHandle} handle */
function readableFromHandle(handle) {
  return new Readable({
    highWaterMark: CHUNK_BYTES,
    read() {
      const stream = this
      void (async () => {
        try {
          const buffer = Buffer.allocUnsafe(CHUNK_BYTES)
          const { bytesRead } = await handle.read(buffer, 0, buffer.length, null)
          if (!stream.destroyed) stream.push(bytesRead ? buffer.subarray(0, bytesRead) : null)
        } catch (error) { stream.destroy(unavailable(error)) }
      })()
    },
    destroy(error, callback) {
      handle.close().then(
        () => callback(error ? unavailable(error) : null),
        (closeError) => callback(unavailable(error ?? closeError)),
      )
    },
  })
}

/** @typedef {import('./recordAttachments.mts').AttachmentStorage} AttachmentStorage */
/** @typedef {import('../../../.cache/proto/matrix/records/v1/UploadChunk.ts').UploadChunk__Output} UploadFrame */
/** @implements {AttachmentStorage} */
export class ControlFileStore {
  /** @param {string} directory */
  constructor(directory) {
    if (typeof directory !== 'string' || !directory || directory.includes('\0')) {
      throw invalid('Invalid file storage directory')
    }
    this.directory = path.resolve(directory)
  }

  async ensureDirectory() {
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    const info = await lstat(this.directory)
    if (!info.isDirectory() || info.isSymbolicLink()) {
      throw new ApplicationError(codes.FAILED_PRECONDITION, 'File storage directory is invalid')
    }
  }

  /**
   * @param {AsyncIterable<UploadFrame>} source
   * @param {import('./uploadBatch.mts').UploadOptions} [options]
   */
  async receiveUploads(source, options = {}) {
    const batch = new UploadBatch(this.directory, options)
    const { signal } = options
    let iterator
    let sourceComplete = false
    try {
      checkUploadCancellation(signal)
      if (!source || typeof source[Symbol.asyncIterator] !== 'function') throw invalid('Invalid file upload stream')
      iterator = source[Symbol.asyncIterator]()
      await this.ensureDirectory()
      while (true) {
        const result = await nextUploadFrame(iterator, signal)
        checkUploadCancellation(signal)
        if (result.done) { sourceComplete = true; break }
        await batch.accept(result.value)
      }
      return await batch.complete()
    } catch (error) {
      await batch.discard()
      throw unavailable(error)
    } finally {
      if (iterator?.return && !sourceComplete) {
        // A blocked generator may delay return until its pending read completes.
        try { void Promise.resolve(iterator.return()).catch(() => {}) } catch { /* Source already failed. */ }
      }
    }
  }

  /** @param {string} value */
  async open(value) {
    const id = fileId(value)
    let handle
    try {
      await this.ensureDirectory()
      const filename = path.join(this.directory, id)
      const before = await lstat(filename)
      if (!before.isFile() || before.isSymbolicLink()) {
        throw new ApplicationError(codes.FAILED_PRECONDITION, 'File content is invalid')
      }
      handle = await open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
      const after = await handle.stat()
      if (!after.isFile() || before.dev !== after.dev || before.ino !== after.ino) {
        throw new ApplicationError(codes.FAILED_PRECONDITION, 'File content changed while opening')
      }
      return readableFromHandle(handle)
    } catch (error) {
      if (handle) { try { await handle.close() } catch { /* Preserve the safe operation error. */ } }
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') throw new ApplicationError(codes.NOT_FOUND, 'File content not found')
      if (error instanceof Error && 'code' in error && error.code === 'ELOOP') throw new ApplicationError(codes.FAILED_PRECONDITION, 'File content is invalid')
      throw unavailable(error)
    }
  }

  /** @param {string} value */
  async remove(value) {
    const id = fileId(value)
    try {
      await this.ensureDirectory()
      const filename = path.join(this.directory, id)
      const info = await lstat(filename)
      if (!info.isFile() || info.isSymbolicLink()) {
        throw new ApplicationError(codes.FAILED_PRECONDITION, 'File content is invalid')
      }
      await unlink(filename)
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw unavailable(error)
    }
  }

  /** @param {readonly { id: string }[]} metadata */
  async discard(metadata) {
    if (!Array.isArray(metadata)) throw invalid('Invalid file metadata')
    const ids = metadata.map((file) => fileId(file?.id))
    const results = await Promise.allSettled(ids.map((id) => this.remove(id)))
    const failed = results.find((result) => result.status === 'rejected')
    if (failed) throw failed.reason
  }
}
