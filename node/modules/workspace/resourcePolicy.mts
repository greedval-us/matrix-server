import { isCatalogId, isPositiveId, isUint64 } from '../../core/unsigned.mts'
import { RESOURCES } from './resources.mts'

export type Resource = keyof typeof RESOURCES
export type Values = Record<string, string>
export const fail = (code: number, message: string) => Object.assign(new Error(message), { code })
export const invalid = () => fail(3, 'Invalid operational resource request')

function isResource(name: string): name is Resource {
  return Object.hasOwn(RESOURCES, name)
}

export function requireResource(name: string): Resource {
  if (!isResource(name)) throw invalid()
  return name
}

export function definition(name: string, write = false) {
  const resource = requireResource(name)
  const result = RESOURCES[resource]
  if (write && result.writable.length === 0) throw fail(7, 'Resource is read-only')
  return result
}

export function idValue(id: unknown, resource: Resource | 'access_key_logs') {
  const validId = resource === 'data_base' ? isCatalogId : isPositiveId
  if (!validId(id)) throw invalid()
  return id
}

function validPayload(value: string) {
  if (Buffer.byteLength(value) > 1_048_576) return false
  try { JSON.parse(value); return true } catch { return false }
}

function validField(resource: Resource, field: string, value: string) {
  switch (field) {
    case 'id': return isCatalogId(value)
    case 'name_table': return /^[A-Za-z0-9_]{1,64}$/.test(value)
    case 'count': return isUint64(value)
    case 'payload': return validPayload(value)
    case 'info': return value.length <= 65_535
    case 'namespace': return value.length <= 128 && value.trim() !== ''
    case 'name': return value.length <= 255 && (resource !== 'work_items' || value.trim() !== '')
    default: return field.startsWith('search_') ? value === '0' || value === '1' : value.length <= 255
  }
}

export function writeValues(resource: Resource, values: Values, create: boolean) {
  const spec = definition(resource, true)
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw invalid()
  const entries = Object.entries(values)
  if (!entries.length) throw invalid()
  if (create && spec.required.some(field => !Object.hasOwn(values, field))) throw invalid()
  for (const [field, value] of entries) {
    if (!spec.writable.includes(field) || typeof value !== 'string') throw invalid()
    if (!create && resource === 'data_base' && (field === 'id' || field === 'name_table')) throw invalid()
    if (!validField(resource, field, value)) throw invalid()
  }
  return entries
}
