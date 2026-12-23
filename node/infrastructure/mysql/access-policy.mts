import { isPositiveId } from '../../core/unsigned.mts'
import grpc from '@grpc/grpc-js'
import { ApplicationError } from '../../core/errors.mts'

export const invalid = () => new ApplicationError(grpc.status.INVALID_ARGUMENT, 'Invalid access key request')
export const unavailable = () => new ApplicationError(grpc.status.UNAVAILABLE, 'Operational database is unavailable')

export function validateId(id: unknown) {
  if (!isPositiveId(id)) throw invalid()
  return id
}

export function validateLabel(value: unknown) {
  const label = typeof value === 'string' ? value.trim() : ''
  if (!label || label.length > 255 || /[\u0000-\u001f\u007f]/.test(label)) throw invalid()
  return label
}

const logResults = new Map([
  ['success', 'l.`status_code` = 0'],
  ['cancelled', 'l.`status_code` = 1'],
  ['error', 'l.`status_code` NOT IN (0, 1)'],
])

export function logResultCondition(result: string) {
  const condition = logResults.get(result)
  if (!condition) throw invalid()
  return condition
}
