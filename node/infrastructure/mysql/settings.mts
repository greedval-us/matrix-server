import { positiveInteger, readSecret } from '../../core/environment.mts'

export function readMysqlSettings(env = process.env, prefix = 'MATRIX_MYSQL') {
  if (!['MATRIX_MYSQL', 'SOURCE_MYSQL', 'IMPORT_MYSQL'].includes(prefix)) throw new Error('Invalid MySQL environment prefix')
  const source = prefix !== 'MATRIX_MYSQL'
  const user = (env[`${prefix}_USER`] ?? '').trim()
  const host = (env[`${prefix}_HOST`] ?? (source ? '' : '127.0.0.1')).trim()
  const database = (env[`${prefix}_DATABASE`] ?? (source ? 'source_data' : 'matrix')).trim()
  if (!user || !host || !/^[A-Za-z0-9_]{1,64}$/.test(database)) throw new Error(`Configure valid ${prefix}_HOST, USER and DATABASE`)
  const passwordName = `${prefix}_PASSWORD`
  const password = readSecret(env, passwordName, 'password')
  if (password === undefined) throw new Error(`Configure ${passwordName} or ${passwordName}_FILE`)
  return Object.freeze({
    host, user, database, password,
    port: positiveInteger(env, `${prefix}_PORT`, 3306, 65535, 'canonical'),
    connectionLimit: positiveInteger(env, `${prefix}_CONNECTION_LIMIT`, 10, 100, 'canonical'),
  })
}
