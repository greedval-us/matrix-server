import { ByteBuffer, CatalogUploadError, utf8 } from './uploadBuffer.mts'

const maxRecord = 4 * 1024 * 1024
const maxDepth = 100
const quote = 0x22, backslash = 0x5c, comma = 0x2c
const openObject = 0x7b, closeObject = 0x7d, openArray = 0x5b, closeArray = 0x5d

const invalidFile = (name: string) => new CatalogUploadError(`Файл «${name}» должен содержать объект JSON или непустой массив объектов в UTF-8.`)

function decodeRecord(bytes: Buffer, name: string) {
  try {
    const text = utf8.decode(bytes)
    JSON.parse(text)
    return text
  } catch { throw invalidFile(name) }
}

// Scan only enough JSON syntax to find one complete object. decodeRecord validates the full grammar.
class RecordBoundary {
  private depth = 0
  private quoted = false
  private escaped = false

  get active() { return this.depth > 0 }

  begin() { this.depth = 1 }

  consume(byte: number, name: string) {
    if (this.quoted) {
      if (this.escaped) this.escaped = false
      else if (byte === backslash) this.escaped = true
      else if (byte === quote) this.quoted = false
      return
    }
    if (byte === quote) this.quoted = true
    else if (byte === closeObject || byte === closeArray) this.depth--
    else if (byte === openObject || byte === openArray) {
      if (++this.depth > maxDepth) throw new CatalogUploadError(`Запись в файле «${name}» превышает ${maxDepth} уровней вложенности.`)
    }
  }
}

type Phase = 'initial' | 'bomSecond' | 'bomThird' | 'start' | 'element' | 'separator' | 'end'

function advance(phase: Phase, byte: number, name: string): Phase {
  if (phase === 'initial') return byte === 0xef ? 'bomSecond' : advance('start', byte, name)
  if (phase === 'bomSecond' || phase === 'bomThird') {
    if (phase === 'bomSecond' && byte === 0xbb) return 'bomThird'
    if (phase === 'bomThird' && byte === 0xbf) return 'start'
    throw invalidFile(name)
  }
  if (byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d) return phase
  if (phase === 'start' && byte === openArray) return 'element'
  if (phase === 'separator' && byte === comma) return 'element'
  if (phase === 'separator' && byte === closeArray) return 'end'
  if (phase === 'start' && byte === openObject) return 'end'
  if (phase === 'element' && byte === openObject) return 'separator'
  throw invalidFile(name)
}

export async function* readUploadRecords(chunks: AsyncIterable<Buffer>, name: string) {
  const buffer = new ByteBuffer(maxRecord, () => new CatalogUploadError(`Запись в файле «${name}» превышает 4 МиБ.`, 413))
  const record = new RecordBoundary()
  let phase: Phase = 'initial'
  for await (const bytes of chunks) {
    let start = 0
    let offset = 0
    for (const byte of bytes) {
      if (record.active) {
        record.consume(byte, name)
        if (!record.active) {
          buffer.append(bytes.subarray(start, offset + 1))
          yield decodeRecord(buffer.take(), name)
        }
      } else {
        // While reading an object, phase describes what may follow it.
        phase = advance(phase, byte, name)
        if (byte === openObject) {
          start = offset
          record.begin()
        }
      }
      offset++
    }
    if (record.active) buffer.append(bytes.subarray(start))
  }
  if (phase !== 'end' || record.active) throw invalidFile(name)
}
