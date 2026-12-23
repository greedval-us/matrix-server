import { createHash } from 'node:crypto'
import type { FileHandle } from 'node:fs/promises'
import grpc from '@grpc/grpc-js'
import { ApplicationError } from '../../core/errors.mts'
import { MAX_RELEASE_BYTES, RELEASE_CHUNK_BYTES, openRegular } from './manifest.mts'

export async function* releaseChunks(handle: FileHandle, signal?: AbortSignal) {
  while (!signal?.aborted) {
    const bytes = Buffer.allocUnsafe(RELEASE_CHUNK_BYTES)
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, null)
    if (!bytesRead || signal?.aborted) return
    yield bytes.subarray(0, bytesRead)
  }
}

function checkSize(size: number) {
  if (size > MAX_RELEASE_BYTES) throw new ApplicationError(grpc.status.RESOURCE_EXHAUSTED, 'Application release exceeds 2 GiB')
}

// Copying and verification use the same bounded read and file identity checks.
export async function inspectArtifact(filename: string, destination?: FileHandle) {
  const { handle, info } = await openRegular(filename)
  try {
    if (!info.size && destination) throw new ApplicationError(grpc.status.INVALID_ARGUMENT, 'Release source must not be empty')
    checkSize(info.size)
    const hash = createHash('sha256')
    let size = 0
    for await (const data of releaseChunks(handle)) {
      size += data.length
      checkSize(size)
      hash.update(data)
      if (destination) await destination.writeFile(data)
    }
    const after = await handle.stat()
    if (size !== info.size || after.size !== info.size || after.mtimeMs !== info.mtimeMs) {
      throw new ApplicationError(grpc.status.FAILED_PRECONDITION, 'Release source changed during publication')
    }
    return { size: String(size), sha256: hash.digest('hex') }
  } finally { await handle.close() }
}
