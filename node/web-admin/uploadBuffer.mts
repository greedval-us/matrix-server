export class CatalogUploadError extends Error {
  readonly status: number
  constructor(message: string, status = 400) {
    super(message)
    this.status = status
  }
}

export const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

// Retain only the current manifest or record, even with one-byte network chunks.
export class ByteBuffer {
  private readonly limit: number
  private readonly overflow: () => Error
  private bytes: Buffer
  private length: number

  constructor(limit: number, overflow: () => Error) {
    this.limit = limit
    this.overflow = overflow
    this.bytes = Buffer.alloc(0)
    this.length = 0
  }

  append(part: Buffer) {
    const needed = this.length + part.length
    if (needed > this.limit) throw this.overflow()
    if (needed > this.bytes.length) {
      const capacity = Math.min(this.limit, Math.max(needed, this.bytes.length * 2, 256))
      const next = Buffer.allocUnsafe(capacity)
      this.bytes.copy(next, 0, 0, this.length)
      this.bytes = next
    }
    part.copy(this.bytes, this.length)
    this.length = needed
  }

  take() {
    const result = this.bytes.subarray(0, this.length)
    this.length = 0
    return result
  }
}
