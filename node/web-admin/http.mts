import { isRecord } from '../core/values.mts'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { CatalogImportError } from './catalog-import.mts'
import { CatalogUploadError } from './import-upload.mts'

const maxBody = 4096

export class HttpError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export function invalidBody() {
  return new HttpError(400, 'Некорректные данные запроса.')
}

export function invalidFilter() {
  return new HttpError(400, 'Некорректные фильтры.')
}

export function json(response: ServerResponse, status: number, data: unknown) {
  const body = Buffer.from(JSON.stringify(data))
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length })
  response.end(body)
}

export function validOrigin(request: IncomingMessage) {
  const { host, origin, 'x-matrix-admin': adminHeader } = request.headers
  if (adminHeader !== '1' || !host || !/^[A-Za-z0-9._:\-\[\]]+$/.test(host)) return false
  try { return origin === new URL('https://' + host).origin }
  catch { return false }
}

export async function readJson(request: IncomingMessage, property?: string, limit = maxBody): Promise<Record<string, unknown>> {
  const mime = (request.headers['content-type'] || '').split(';', 1)[0]?.trim().toLowerCase()
  if (mime !== 'application/json') throw new HttpError(415, 'Отправьте запрос в формате JSON.')
  const tooLarge = () => new HttpError(413, 'Запрос слишком большой.')
  if (Number(request.headers['content-length']) > limit) throw tooLarge()
  let size = 0
  const chunks: Buffer[] = []
  const deadline = setTimeout(() => request.destroy(), 15_000).unref()
  try {
    for await (const chunk of request.iterator({ destroyOnReturn: false })) {
      size += chunk.length
      if (size > limit) throw tooLarge()
      chunks.push(chunk)
    }
  } finally {
    clearTimeout(deadline)
  }
  let value: unknown
  try { value = JSON.parse(Buffer.concat(chunks, size).toString('utf8')) }
  catch { throw invalidBody() }
  if (!isRecord(value)) throw invalidBody()
  const keys = Object.keys(value)
  if (property === undefined ? keys.length !== 0 : keys.length !== 1 || keys[0] !== property) throw invalidBody()
  return value
}

export function normalizeLabel(value: unknown) {
  const label = typeof value === 'string' ? value.trim() : ''
  if (!label || label.length > 255 || /[\u0000-\u001f\u007f]/.test(label)) return null
  return label
}

export async function readLabel(request: IncomingMessage) {
  const input = await readJson(request, 'label')
  const label = normalizeLabel(input.label)
  if (label === null) throw invalidBody()
  return label
}

export function readFilters(query: string, allowed: string[]) {
  const filters: Record<string, string> = Object.create(null)
  for (const [name, value] of new URLSearchParams(query)) {
    if (!allowed.includes(name) || Object.hasOwn(filters, name)) throw invalidFilter()
    filters[name] = value
  }
  return filters
}

export function errorCode(error: unknown) {
  return error && typeof error === 'object' && 'code' in error ? error.code : undefined
}

export function publicError(error: unknown) {
  if (error instanceof HttpError) return error
  if (error instanceof CatalogUploadError) return new HttpError(error.status, error.message)
  if (error instanceof CatalogImportError) {
    const statuses: Record<number, number> = { 3: 400, 6: 409, 8: 413, 9: 503, 14: 503 }
    return new HttpError(statuses[error.code] ?? 500, error.message)
  }
  if (errorCode(error) === 3) return invalidBody()
  if (errorCode(error) === 5) return new HttpError(404, 'Запись каталога не найдена.')
  if (errorCode(error) === 9) return new HttpError(409, 'Не удалось подтвердить свободный идентификатор базы. Проверьте опубликованный каталог индекса.')
  if (errorCode(error) === 14) return new HttpError(503, 'База данных временно недоступна.')
  return new HttpError(500, 'Не удалось выполнить запрос.')
}
