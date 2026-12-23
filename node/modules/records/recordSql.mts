import { ApplicationError, APPLICATION_ERROR_CODES as codes } from '../../core/errors.mts'
import { validateId } from './fields.mts'

export const quote = (key: string) => `\`${key}\``
export const missing = () => new ApplicationError(codes.NOT_FOUND, 'Control record or file was not found')

export function storedId(value: unknown, { insert = false } = {}) {
  try {
    if (typeof value === 'number' && !Number.isSafeInteger(value)) throw new Error()
    let id = String(value)
    // mysql2 OK packets may decode an unsigned insert ID as a signed integer.
    if (insert && /^-[1-9][0-9]*$/.test(id)) id = BigInt.asUintN(64, BigInt(id)).toString()
    return validateId(id)
  } catch { throw new ApplicationError(codes.INTERNAL, 'Invalid stored control record identity') }
}
