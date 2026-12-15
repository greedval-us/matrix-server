import { randomUUID } from 'node:crypto'
import { lstat, open, rename, unlink, type FileHandle } from 'node:fs/promises'
import path from 'node:path'
import type { File__Output as Attachment } from '../../../.cache/proto/matrix/records/v1/File.ts'
import type { UploadChunk__Output as UploadFrame } from '../../../.cache/proto/matrix/records/v1/UploadChunk.ts'
import { ApplicationError, APPLICATION_ERROR_CODES as codes } from '../../core/errors.mjs'
import { checkUploadCancellation } from './uploadFrames.mts'

const MAX_UINT64 = 18446744073709551615n
export const CHUNK_BYTES = 65536
const CONTROL_CHARACTERS = /\p{Cc}/u

const invalid = (message: string) => new ApplicationError(codes.INVALID_ARGUMENT, message)
const exhausted = (message: string) => new ApplicationError(codes.RESOURCE_EXHAUSTED, message)

function uint64(value: unknown, label: string, positive = false) {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,19})$/.test(value)) {
    throw invalid(`Invalid ${label}`)
  }
  const number = BigInt(value)
  if (number > MAX_UINT64 || (positive && number === 0n)) throw invalid(`Invalid ${label}`)
  return number
}

function displayName(value: unknown) {
  if (typeof value !== 'string' || CONTROL_CHARACTERS.test(value)) throw invalid('Invalid file name')
  // Browsers and native clients may supply either platform's source path.
  // Only a display basename survives; content paths are always generated UUIDs.
  const name = path.posix.basename(path.win32.basename(value))
  if (!name.trim() || name === '.' || name === '..' || name.includes(':') || [...name].length > 255) {
    throw invalid('Invalid file name')
  }
  return name
}

function mimeType(value: unknown) {
  if (value === undefined || value === '') return 'application/octet-stream'
  if (typeof value !== 'string' || value.length > 255 || !/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(value)) {
    throw invalid('Invalid file MIME type')
  }
  return value
}

function limit(value: number, label: string, minimum = 0) {
  if (!Number.isSafeInteger(value) || value < minimum) throw invalid(`Invalid ${label}`)
  return value
}

export interface UploadOptions {
  maxFileBytes?: number
  maxBatchBytes?: number
  maxFiles?: number
  signal?: AbortSignal
}

interface PendingFile {
  handle: FileHandle
  tempPath: string
  finalPath: string
  metadata: Attachment
  size: bigint
  written: bigint
}

export class UploadBatch {
  private readonly directory: string
  private readonly signal: AbortSignal | undefined
  private readonly maxFileBytes: bigint
  private readonly maxBatchBytes: bigint
  private readonly maxFiles: number
  private readonly ownedPaths = new Set<string>()
  private readonly metadata: Attachment[] = []
  private current: PendingFile | undefined
  private rowId: string | undefined
  private declaredBatchBytes = 0n

  constructor(directory: string, { maxFileBytes = 26214400, maxBatchBytes = 104857600, maxFiles = 20, signal }: UploadOptions) {
    this.directory = directory
    this.signal = signal
    this.maxFileBytes = BigInt(limit(maxFileBytes, 'file byte limit'))
    this.maxBatchBytes = BigInt(limit(maxBatchBytes, 'batch byte limit'))
    this.maxFiles = limit(maxFiles, 'file count limit', 1)
  }

  async accept(frame: UploadFrame) {
    const isHeader = frame && Object.hasOwn(frame, 'header')
    const isData = frame && Object.hasOwn(frame, 'data')
    if (!frame || typeof frame !== 'object' || isHeader === isData ||
        (frame.chunk !== undefined && frame.chunk !== (isHeader ? 'header' : 'data'))) {
      throw invalid('Invalid file upload frame')
    }
    if (isHeader) {
      await this.finishFile()
      await this.startFile(frame.header)
    } else await this.write(frame.data)
  }

  private async startFile(header: UploadFrame['header']) {
    if (this.metadata.length >= this.maxFiles) throw exhausted('Too many files in upload batch')
    if (!header || typeof header !== 'object') throw invalid('Invalid file upload header')
    uint64(header.row_id, 'row ID', true)
    if (this.rowId !== undefined && this.rowId !== header.row_id) throw invalid('Upload batch must use one row ID')
    this.rowId = header.row_id
    const size = uint64(header.size, 'file size')
    if (size > this.maxFileBytes) throw exhausted('File exceeds upload byte limit')
    this.declaredBatchBytes += size
    if (this.declaredBatchBytes > this.maxBatchBytes) throw exhausted('Upload batch exceeds byte limit')
    const id = randomUUID()
    const metadata = { id, name: displayName(header.name), size: header.size, mime_type: mimeType(header.mime_type) }
    const tempPath = path.join(this.directory, `.${id}.${randomUUID()}.part`)
    checkUploadCancellation(this.signal)
    const handle = await open(tempPath, 'wx', 0o600)
    this.ownedPaths.add(tempPath)
    this.current = { handle, tempPath, finalPath: path.join(this.directory, id), metadata, size, written: 0n }
  }

  private async write(data: UploadFrame['data']) {
    const file = this.current
    if (!file || !Buffer.isBuffer(data)) throw invalid('File data must follow a header')
    if (data.length > CHUNK_BYTES) throw exhausted('File data chunk exceeds byte limit')
    if (file.written + BigInt(data.length) > file.size) throw invalid('File data exceeds its declared size')
    let offset = 0
    while (offset < data.length) {
      checkUploadCancellation(this.signal)
      const { bytesWritten } = await file.handle.write(data, offset, data.length - offset, null)
      if (!bytesWritten) throw new ApplicationError(codes.INTERNAL, 'File write did not complete')
      offset += bytesWritten
    }
    file.written += BigInt(data.length)
  }

  private async finishFile() {
    const file = this.current
    if (!file) return
    if (file.written !== file.size) throw invalid('File data does not match its declared size')
    checkUploadCancellation(this.signal)
    await file.handle.close()
    this.current = undefined
    try {
      await lstat(file.finalPath)
      throw new ApplicationError(codes.ALREADY_EXISTS, 'File ID collision')
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
    }
    checkUploadCancellation(this.signal)
    await rename(file.tempPath, file.finalPath)
    this.ownedPaths.delete(file.tempPath)
    this.ownedPaths.add(file.finalPath)
    this.metadata.push(file.metadata)
  }

  async complete() {
    await this.finishFile()
    if (!this.metadata.length) throw invalid('Upload batch must contain a file')
    checkUploadCancellation(this.signal)
    return this.metadata
  }

  async discard() {
    try { await this.current?.handle.close() } catch { /* Still attempt every owned path. */ }
    await Promise.allSettled([...this.ownedPaths].map(filename => unlink(filename)))
  }
}
