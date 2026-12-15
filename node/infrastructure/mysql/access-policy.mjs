import grpc from '@grpc/grpc-js'
import { ApplicationError } from '../../core/errors.mjs'

const maxId = 18_446_744_073_709_551_615n
export const invalid = () => new ApplicationError(grpc.status.INVALID_ARGUMENT, 'Invalid access key request')
export const unavailable = () => new ApplicationError(grpc.status.UNAVAILABLE, 'Operational database is unavailable')

export function validateId(id) {
  if (typeof id !== 'string' || !/^[1-9][0-9]{0,19}$/.test(id) || BigInt(id) > maxId) throw invalid()
  return id
}

export function validateLabel(value) {
  const label = typeof value === 'string' ? value.trim() : ''
  if (!label || label.length > 255 || /[\u0000-\u001f\u007f]/.test(label)) throw invalid()
  return label
}

const logResults = new Map([
  ['success', 'l.`status_code` = 0'],
  ['cancelled', 'l.`status_code` = 1'],
  ['error', 'l.`status_code` NOT IN (0, 1)'],
])

export function logResultCondition(result) {
  const condition = logResults.get(result)
  if (!condition) throw invalid()
  return condition
}
