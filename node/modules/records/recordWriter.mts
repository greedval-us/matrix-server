import type { RecordConnection, RecordDatabase } from './recordDatabase.mts'
import type { File__Output as Attachment } from '../../../.cache/proto/matrix/records/v1/File.ts'
import { missing, quote, storedId } from './recordSql.mts'

type Entries = readonly [column: string, value: string | null][]
type WriteDatabase = Pick<RecordDatabase, 'write'>

// Column names come from validateValues. Only the repository owns transaction boundaries.
export class RecordWriter {
  private readonly database: WriteDatabase

  constructor(database: WriteDatabase) { this.database = database }

  async insert(entries: Entries) {
    const columns = entries.map(([key]) => quote(key)).join(', ')
    const placeholders = entries.map(() => '?').join(', ')
    const result = await this.database.write(
      `INSERT INTO \`control\` (${columns}) VALUES (${placeholders})`, entries.map(([, value]) => value),
    )
    return storedId(result.insertId, { insert: true })
  }

  async update(id: string, entries: Entries, connection?: RecordConnection) {
    const assignments = entries.map(([key]) => `${quote(key)} = ?`).join(', ')
    const values = entries.map(([, value]) => value)
    await this.database.write(`UPDATE \`control\` SET ${assignments} WHERE \`id\` = ?`, [...values, id], connection)
  }

  async replaceFiles(id: string, files: readonly Attachment[], connection: RecordConnection) {
    await this.database.write('UPDATE `control` SET `files` = ? WHERE `id` = ?', [JSON.stringify(files), id], connection)
  }

  async delete(id: string, connection: RecordConnection) {
    const result = await this.database.write('DELETE FROM `control` WHERE `id` = ?', [id], connection)
    if (!result.affectedRows) throw missing()
  }
}
