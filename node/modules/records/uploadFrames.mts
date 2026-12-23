import type { UploadChunk__Output as UploadFrame } from '../../../.cache/proto/matrix/records/v1/UploadChunk.ts'
import { ApplicationError, APPLICATION_ERROR_CODES as codes } from '../../core/errors.mts'

export function checkUploadCancellation(signal?: AbortSignal) {
  if (signal?.aborted) throw cancelled()
}

const cancelled = () => new ApplicationError(codes.CANCELLED, 'File upload cancelled')

// The input may stall before the first header or in the middle of a file.
export async function nextUploadFrame(iterator: AsyncIterator<UploadFrame>, signal?: AbortSignal) {
  if (!signal) return iterator.next()
  checkUploadCancellation(signal)
  const interruption = Promise.withResolvers<never>()
  const abort = () => interruption.reject(cancelled())
  signal.addEventListener('abort', abort, { once: true })
  try { return await Promise.race([iterator.next(), interruption.promise]) }
  finally { signal.removeEventListener('abort', abort) }
}
