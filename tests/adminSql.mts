import { mysqlPool } from './sqlFixture.mts'
import type { Pool } from 'mysql2/promise'

export type Parameter = string | number | null
export interface Statement { sql: string; params: Parameter[] }
export type Reply = Record<string, unknown>[] | { affectedRows: number } | { insertId: number | string }

// The driver overloads execute for query options and arbitrary row projections.
// The admin adapter only issues SQL strings with positional parameters.
export function sqlExecutor(reply: (sql: string, params: Parameter[]) => Reply | Promise<Reply>): Pick<Pool, 'execute'> {
  const pool = mysqlPool({
    async execute(sql, params = []) {
      const values = params.map(value => {
        if (Buffer.isBuffer(value)) throw new TypeError('Unexpected binary parameter')
        return value
      })
      return [await reply(sql, values), []]
    },
  })
  return { execute: pool.execute }
}
