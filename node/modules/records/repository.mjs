// @ts-check
/** @typedef {import('./recordDatabase.mts').RecordConnection} Connection */
/** @typedef {import('../../../.cache/proto/matrix/records/v1/UpdateRequest.ts').UpdateRequest__Output['values']} Values */
/** @typedef {import('../../../.cache/proto/matrix/records/v1/File.ts').File__Output} Attachment */
import { ApplicationError, APPLICATION_ERROR_CODES as codes } from '../../core/errors.mjs'
import { editCondition } from './editCondition.mts'
import { MAX_ROW_FILES, validateFileId, validateFiles, validateId, validateValues } from './fields.mjs'
import { RecordDatabase } from './recordDatabase.mts'
import { RecordReader } from './recordReader.mts'
import { missing } from './recordSql.mts'
import { RecordWriter } from './recordWriter.mts'

/** @typedef {import('./recordAttachments.mts').AttachmentRepository} AttachmentRepository */
/** @implements {AttachmentRepository} */
export class ControlRepository {
  /** @param {import('./recordDatabase.mts').RecordPool} pool */
  constructor(pool) {
    this.database = new RecordDatabase(pool)
    this.reader = new RecordReader(this.database)
    this.writer = new RecordWriter(this.database)
  }

  /** @param {import('../../../.cache/proto/matrix/records/v1/ListRequest.ts').ListRequest} request */
  list(request) { return this.reader.list(request) }
  /** @param {string} id */
  get(id) { return this.reader.get(id) }
  /** @param {string} id */
  listFiles(id) { return this.reader.files(id) }

  /** @param {Values} values */
  async create(values) {
    const entries = validateValues(values, { create: true })
    const id = await this.writer.insert(entries)
    return this.get(id)
  }

  /** @param {string} id @param {Values} values @param {Values} [expectedValues] */
  async update(id, values, expectedValues = {}) {
    validateId(id)
    const entries = validateValues(values)
    const check = editCondition(values, expectedValues)
    /** @param {Connection} [connection] */
    const save = async connection => {
      if (check) {
        const current = await this.reader.get(id, connection, { lock: true })
        check(current.values)
      }
      await this.writer.update(id, entries, connection)
      return this.reader.get(id, connection)
    }
    return check ? this.database.transaction(save) : save()
  }

  /** @param {string} id */
  async delete(id) {
    validateId(id)
    return this.database.transaction(async connection => {
      const files = await this.reader.files(id, connection, { lock: true })
      if (files.length) throw new ApplicationError(codes.FAILED_PRECONDITION, 'Remove record attachments before deleting the record')
      await this.writer.delete(id, connection)
      return { deleted: true }
    })
  }

  /** @param {string} id @param {Attachment[]} metadata */
  async addFiles(id, metadata) {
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

  /** @param {string} rowId @param {string} fileId */
  async getFile(rowId, fileId) {
    validateFileId(fileId)
    const file = (await this.listFiles(rowId)).find(file => file.id === fileId)
    if (!file) throw missing()
    return file
  }

  /** @param {string} rowId @param {string} fileId */
  async removeFile(rowId, fileId) {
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
