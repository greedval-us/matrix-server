import type { UpdateRequest__Output } from '../../../.cache/proto/matrix/records/v1/UpdateRequest.ts'
import { APPLICATION_ERROR_CODES, ApplicationError } from '../../core/errors.mjs'
import { invalid, validateValues } from './fields.mjs'

type Values = UpdateRequest__Output['values']

/** Validate the complete set of preconditions before opening a transaction. */
export function editCondition(values: Values, expected: UpdateRequest__Output['expected_values']) {
  // proto-loader supplies an empty map for clients predating conditional edits.
  if (Object.keys(expected).length === 0) return null
  const keys = Object.keys(values)
  if (validateValues(expected).length !== keys.length || keys.some(key => !Object.hasOwn(expected, key))) {
    throw invalid()
  }
  return (current: Values) => {
    if (keys.some(key => current[key] !== expected[key])) {
      throw new ApplicationError(APPLICATION_ERROR_CODES.ABORTED, 'Record fields changed since editing began')
    }
  }
}
