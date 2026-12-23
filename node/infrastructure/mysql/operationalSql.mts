import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise'
import { fail } from '../../modules/workspace/resourcePolicy.mts'

export type Row = Record<string, unknown> & { id: number | string }
export type Parameter = string | number | null
export type Execute = <T extends RowDataPacket[] | ResultSetHeader = (Row & RowDataPacket)[]>(sql: string, parameters?: Parameter[]) => Promise<T>
export const quoted = (value: string) => `\`${value}\``
export const unavailable = () => fail(14, 'Operational database is unavailable')
