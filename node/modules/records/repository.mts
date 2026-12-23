import type { UpdateRequest__Output } from '../../../.cache/proto/matrix/records/v1/UpdateRequest.ts'
import type { File__Output as Attachment } from '../../../.cache/proto/matrix/records/v1/File.ts'
import type { AttachmentRepository } from './recordAttachments.mts'
import { ApplicationError, APPLICATION_ERROR_CODES as codes } from '../../core/errors.mts'
import { editCondition } from './editCondition.mts'
import { MAX_ROW_FILES, validateFileId, validateFiles, validateId, validateValues } from './fields.mts'
import { RecordDatabase, type RecordConnection as Connection, type RecordPool } from './recordDatabase.mts'
import { RecordReader } from './recordReader.mts'
import { missing } from './recordSql.mts'
import { RecordWriter } from './recordWriter.mts'

export type { Connection, Attachment, AttachmentRepository }
export type Values = UpdateRequest__Output['values']

export class ControlRepository implements AttachmentRepository {
  private readonly database: RecordDatabase
  private readonly reader: RecordReader
  private readonly writer: RecordWriter

  constructor(pool: RecordPool) {
    this.database = new RecordDatabase(pool)
    this.reader = new RecordReader(this.database)
    this.writer = new RecordWriter(this.database)
  }

  list(request: unknown) { return this.reader.list(request) }
  get(id: unknown) { return this.reader.get(id) }
  listFiles(id: string) { return this.reader.files(id) }

  async create(values: Record<string, unknown>) {
    const entries = validateValues(values, { create: true })
    const id = await this.writer.insert(entries)
    return this.get(id)
  }

  async update(input: unknown, values: Record<string, unknown>, expectedValues: Values = {}) {
    const id = validateId(input)
    const entries = validateValues(values)
    const check = editCondition(values, expectedValues)
    const save = async (connection?: Connection) => {
      if (check) {
        const current = await this.reader.get(id, connection, { lock: true })
        check(current.values)
      }
      await this.writer.update(id, entries, connection)
      return this.reader.get(id, connection)
    }
    return check ? this.database.transaction(save) : save()
  }

  async delete(input: unknown) {
    const id = validateId(input)
    return this.database.transaction(async connection => {
      const files = await this.reader.files(id, connection, { lock: true })
      if (files.length) throw new ApplicationError(codes.FAILED_PRECONDITION, 'Remove record attachments before deleting the record')
      await this.writer.delete(id, connection)
      return { deleted: true }
    })
  }

  async addFiles(id: string, metadata: unknown) {
    validateId(id)
    const added = validateFiles(metadata)
    return this.database.transaction(async connection => {
      const files = await this.reader.files(id, connection, { lock: true })
      const ids = new Set(files.map(file => file.id))
      if (added.some(file => ids.has(file.id))) throw new ApplicationError(codes.ALREADY_EXISTS, 'Control file already exists')
      if (files.length + added.length > MAX_ROW_FILES) throw new ApplicationError(codes.RESOURCE_EXHAUSTED, 'Control record attachment limit exceeded')
      await this.writer.replaceFiles(id, [...files, ...added], connection)
      return added
    })
  }

  async getFile(rowId: string, fileId: string) {
    validateFileId(fileId)
    const file = (await this.listFiles(rowId)).find(file => file.id === fileId)
    if (!file) throw missing()
    return file
  }

  async removeFile(rowId: string, fileId: string) {
    validateId(rowId)
    validateFileId(fileId)
    return this.database.transaction(async connection => {
      const files = await this.reader.files(rowId, connection, { lock: true })
      const file = files.find(file => file.id === fileId)
      if (!file) throw missing()
      await this.writer.replaceFiles(rowId, files.filter(file => file.id !== fileId), connection)
      return file
    })
  }
}
