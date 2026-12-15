import { RESOURCES } from '../../modules/workspace/resources.mjs'

export type Resource = keyof typeof RESOURCES
export type Values = Record<string, string>
const UINT64_MAX = 18446744073709551615n
const CATALOG_MAX = 4294967295n
export const fail = (code: number, message: string) => Object.assign(new Error(message), { code })
export const invalid = () => fail(3, 'Invalid operational resource request')

export function definition(resource: Resource, write = false) {
  if (!Object.hasOwn(RESOURCES, resource)) throw invalid()
  const result = RESOURCES[resource]
  if (write && result.writable.length === 0) throw fail(7, 'Resource is read-only')
  return result
}

export function idValue(id: string, resource: Resource | 'access_key_logs') {
  if (typeof id !== 'string' || !/^[1-9][0-9]{0,19}$/.test(id)) throw invalid()
  if (BigInt(id) > (resource === 'data_base' ? CATALOG_MAX : UINT64_MAX)) throw invalid()
  return id
}

export function writeValues(resource: Resource, values: Values, create: boolean) {
  const spec = definition(resource, true)
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw invalid()
  const entries = Object.entries(values)
  if (!entries.length) throw invalid()
  for (const [field, value] of entries) {
    if (!spec.writable.includes(field) || typeof value !== 'string') throw invalid()
    if (!create && resource === 'data_base' && ['id', 'name_table'].includes(field)) throw invalid()
    if (field === 'id') idValue(value, resource)
    else if (field === 'name_table') {
      if (!/^[A-Za-z0-9_]{1,64}$/.test(value)) throw invalid()
    } else if (field === 'count') {
      if (!/^(0|[1-9][0-9]{0,19})$/.test(value) || BigInt(value) > UINT64_MAX) throw invalid()
    } else if (field.startsWith('search_')) {
      if (!['0', '1'].includes(value)) throw invalid()
    } else if (field === 'payload') {
      if (Buffer.byteLength(value) > 1_048_576) throw invalid()
      try { JSON.parse(value) } catch { throw invalid() }
    } else {
      const maximum = field === 'info' ? 65_535 : field === 'namespace' ? 128 : 255
      if (value.length > maximum || (resource === 'work_items' && ['namespace', 'name'].includes(field) && !value.trim())) throw invalid()
    }
  }
  if (create && spec.required.some(field => !Object.hasOwn(values, field))) throw invalid()
  return entries
}
