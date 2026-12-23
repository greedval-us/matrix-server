import type { IncomingHttpHeaders } from 'node:http'
import { isRecord } from '../core/values.mts'
import { ByteBuffer, CatalogUploadError, utf8 } from './uploadBuffer.mts'
import { readUploadRecords } from './uploadRecords.mts'
export { CatalogUploadError }

export interface UploadRequest {
  headers: IncomingHttpHeaders
  iterator(options: { destroyOnReturn: false }): AsyncIterator<Buffer>
}

interface UploadDescription { name: string; size: number }

const maxManifest = 1024 * 1024
const maxFiles = 4096
const maxContent = 64 * 1024 ** 3

const invalidManifest = () => new CatalogUploadError('Некорректное описание загружаемых файлов.')
const tooLarge = () => new CatalogUploadError('Размер выбранных файлов превышает 64 ГиБ.', 413)

class BodyReader {
  private readonly iterator: AsyncIterator<Buffer>
  private bytes: Buffer

  constructor(request: UploadRequest) {
    this.iterator = request.iterator({ destroyOnReturn: false })
    this.bytes = Buffer.alloc(0)
  }

  async available() {
    while (!this.bytes.length) {
      const { value, done } = await this.iterator.next()
      if (done) return false
      this.bytes = value
    }
    return true
  }

  close() { return this.iterator.return?.() }

  private take(length: number) {
    const part = this.bytes.subarray(0, length)
    this.bytes = this.bytes.subarray(length)
    return part
  }

  async manifest() {
    const buffer = new ByteBuffer(maxManifest, () => new CatalogUploadError('Описание загрузки превышает 1 МиБ.', 413))
    while (await this.available()) {
      const end = this.bytes.indexOf(10)
      buffer.append(this.take(end < 0 ? this.bytes.length : end))
      if (end >= 0) {
        this.take(1)
        return buffer.take()
      }
    }
    throw invalidManifest()
  }

  async *file({ name, size }: UploadDescription) {
    while (size > 0) {
      if (!await this.available()) throw new CatalogUploadError(`Загрузка файла «${name}» оборвалась.`)
      const part = this.take(Math.min(size, this.bytes.length))
      size -= part.length
      yield part
    }
  }
}

function parseManifest(bytes: Buffer) {
  let manifest: unknown
  try { manifest = JSON.parse(utf8.decode(bytes)) } catch { throw invalidManifest() }
  if (!isRecord(manifest) || !isRecord(manifest.metadata) || !Array.isArray(manifest.files)
    || Object.keys(manifest).length !== 2 || !manifest.files.length) throw invalidManifest()
  if (manifest.files.length > maxFiles) throw new CatalogUploadError(`Выберите не более ${maxFiles} JSON-файлов.`, 413)
  const files: UploadDescription[] = []
  let contentSize = 0
  for (const file of manifest.files) {
    if (!isRecord(file) || Object.keys(file).length !== 2 || typeof file.size !== 'number' || !Number.isSafeInteger(file.size) || file.size < 0
      || typeof file.name !== 'string' || !file.name.isWellFormed() || [...file.name].length > 255
      || /[/\\\p{Cc}\p{Cf}]/u.test(file.name) || !/\.json$/i.test(file.name)) throw invalidManifest()
    files.push({ name: file.name, size: file.size })
    contentSize += file.size
    if (contentSize > maxContent) throw tooLarge()
  }
  return { metadata: manifest.metadata, files, contentSize }
}

async function* readFiles(reader: BodyReader, descriptions: UploadDescription[]) {
  try {
    for (const file of descriptions) {
      let complete = false
      async function* readRecords() {
        yield* readUploadRecords(reader.file(file), file.name)
        complete = true
      }
      yield { name: file.name, records: readRecords() }
      if (!complete) throw new CatalogUploadError(`Чтение файла «${file.name}» не завершено.`)
    }
    if (await reader.available()) throw new CatalogUploadError('После последнего файла обнаружены лишние данные.')
  } finally {
    await reader.close()
  }
}

export async function readImportUpload(request: UploadRequest) {
  const mime = (request.headers['content-type'] ?? '').split(';', 1)[0]?.trim().toLowerCase()
  if (mime !== 'application/octet-stream') throw new CatalogUploadError('Требуется двоичная загрузка папки с JSON-файлами.', 415)
  const length = request.headers['content-length']
  if (length !== undefined && Number(length) > maxManifest + 1 + maxContent) throw tooLarge()
  const reader = new BodyReader(request)
  try {
    const bytes = await reader.manifest()
    const { metadata, files, contentSize } = parseManifest(bytes)
    if (length !== undefined && Number(length) !== bytes.length + 1 + contentSize) {
      throw new CatalogUploadError('Размер запроса не совпадает с описанием файлов.')
    }
    return { metadata, files: readFiles(reader, files) }
  } catch (error) {
    await reader.close()
    throw error
  }
}
