import type { Record__Output } from '../../../.cache/proto/matrix/records/v1/Record.ts'
import type { RecordPage__Output } from '../../../.cache/proto/matrix/records/v1/RecordPage.ts'
import type { RecordConnection, RecordDatabase, StoredRow } from './recordDatabase.mts'
import { missing, quote, storedId } from './recordSql.mts'
import { ApplicationError, APPLICATION_ERROR_CODES as codes } from '../../core/errors.mts'
import { CONTROL_COLUMNS, CONTROL_FIELDS, MAX_ROW_FILES, listOptions, readFiles, validateId } from './fields.mts'

const selection = [...CONTROL_FIELDS, 'files'].map(quote).join(', ')
const summarySelection = [...CONTROL_FIELDS.map(quote), 'JSON_LENGTH(`files`) AS `file_count`'].join(', ')
const substringCondition = (key: string) => `COALESCE(CAST(${quote(key)} AS CHAR), '') LIKE ? ESCAPE '='`

// Explicit escaping keeps %, _ and = literal independently of SQL mode.
const substringPattern = (value: string) => `%${value.replace(/[=%_]/g, character => `=${character}`)}%`

type ControlRow = Omit<Record__Output, 'file_count'> & { file_count?: number }
type ControlPage = Omit<RecordPage__Output, 'rows'> & { rows: ControlRow[] }
type ReadDatabase = Pick<RecordDatabase, 'select'>

function rowValue(row: StoredRow): ControlRow {
  const id = storedId(row.id)
  const values = Object.fromEntries(CONTROL_FIELDS.map(key => [key, key === 'id' ? id : row[key] == null ? '' : String(row[key])]))
  if (!Object.hasOwn(row, 'file_count')) return { id, values, files: readFiles(row.files) }
  const count = Number(totalValue(row.file_count))
  if (count > MAX_ROW_FILES) throw new ApplicationError(codes.INTERNAL, 'Invalid attachment count')
  return { id, values, files: [], file_count: count }
}

function totalValue(value: unknown) {
  if ((typeof value === 'number' && !Number.isSafeInteger(value)) || !/^(0|[1-9][0-9]*)$/.test(String(value))) {
    throw new ApplicationError(codes.INTERNAL, 'Invalid stored control record count')
  }
  return String(value)
}

export class RecordReader {
  private readonly database: ReadDatabase

  constructor(database: ReadDatabase) { this.database = database }

  async list(request: unknown = {}): Promise<ControlPage> {
    const { query, filters, key, direction, limit, offset } = listOptions(request)
    const conditions = []
    const parameters = []
    if (query) {
      conditions.push(`(${CONTROL_FIELDS.map(substringCondition).join(' OR ')})`)
      parameters.push(...CONTROL_FIELDS.map(() => substringPattern(query)))
    }
    for (const [field, value] of filters) {
      const exact = field === 'date' || field === 'location'
      conditions.push(exact ? `${quote(field)} = ?` : substringCondition(field))
      parameters.push(exact ? value : substringPattern(value))
    }
    const where = conditions.length ? ` WHERE ${conditions.join(' AND ')}` : ''
    const order = `${quote(key)} ${direction}${key === 'id' ? '' : `, \`id\` ${direction}`}`
    const omitFiles = request !== null && typeof request === 'object' && 'omit_files' in request && request.omit_files === true
    const columns = omitFiles ? summarySelection : selection
    const rows = await this.database.select(`SELECT ${columns} FROM \`control\`${where} ORDER BY ${order} LIMIT ? OFFSET ?`, [...parameters, limit, offset])
    const [count] = await this.database.select(`SELECT CAST(COUNT(*) AS CHAR) AS total FROM \`control\`${where}`, parameters)
    return { columns: CONTROL_COLUMNS.map(column => ({ ...column })), rows: rows.map(rowValue), total: totalValue(count?.total) }
  }

  async get(input: unknown, connection?: RecordConnection, { lock = false } = {}) {
    const id = validateId(input)
    const [row] = await this.database.select(`SELECT ${selection} FROM \`control\` WHERE \`id\` = ?${lock ? ' FOR UPDATE' : ''}`, [id], connection)
    if (!row) throw missing()
    return rowValue(row)
  }

  async files(id: string, connection?: RecordConnection, { lock = false } = {}) {
    validateId(id)
    const [row] = await this.database.select(`SELECT \`files\` FROM \`control\` WHERE \`id\` = ?${lock ? ' FOR UPDATE' : ''}`, [id], connection)
    if (!row) throw missing()
    return readFiles(row.files)
  }
}
