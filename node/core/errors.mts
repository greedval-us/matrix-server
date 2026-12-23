import grpc from '@grpc/grpc-js'

export const APPLICATION_ERROR_CODES = Object.freeze({
  CANCELLED: grpc.status.CANCELLED,
  NOT_FOUND: grpc.status.NOT_FOUND,
  ALREADY_EXISTS: grpc.status.ALREADY_EXISTS,
  INTERNAL: grpc.status.INTERNAL,
  INVALID_ARGUMENT: grpc.status.INVALID_ARGUMENT,
  ABORTED: grpc.status.ABORTED,
  FAILED_PRECONDITION: grpc.status.FAILED_PRECONDITION,
  RESOURCE_EXHAUSTED: grpc.status.RESOURCE_EXHAUSTED,
  UNAVAILABLE: grpc.status.UNAVAILABLE,
})

export class ApplicationError extends Error {
  readonly code: grpc.status
  constructor(code: grpc.status, message: string) { super(message); this.code = code }
}

const publicCodes = new Set([
  grpc.status.CANCELLED, grpc.status.INVALID_ARGUMENT, grpc.status.NOT_FOUND,
  grpc.status.ALREADY_EXISTS, grpc.status.PERMISSION_DENIED,
  grpc.status.RESOURCE_EXHAUSTED, grpc.status.FAILED_PRECONDITION,
  grpc.status.UNAUTHENTICATED, grpc.status.DEADLINE_EXCEEDED,
])

export function toRpcError(error: unknown) {
  if (!error || typeof error !== 'object' || !('code' in error) || typeof error.code !== 'number') {
    return new ApplicationError(grpc.status.INTERNAL, 'Request failed')
  }
  if (error instanceof ApplicationError && error.code === grpc.status.ABORTED) return new ApplicationError(error.code, error.message)
  if (publicCodes.has(error.code) && 'message' in error && typeof error.message === 'string') {
    return new ApplicationError(error.code, error.message)
  }
  if (error.code === grpc.status.UNAVAILABLE) return new ApplicationError(grpc.status.UNAVAILABLE, 'Service dependency is unavailable')
  return new ApplicationError(grpc.status.INTERNAL, 'Request failed')
}
