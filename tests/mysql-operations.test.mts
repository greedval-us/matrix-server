import { present } from './expectValue.mts'
import type { PoolOptions } from 'mysql2/promise'
import { mysqlPool, type SqlCall, type SqlValues } from './sqlFixture.mts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'

test('standalone MySQL settings support password files and reject ambiguous secrets and malformed ports', async () => {
  const { readMysqlSettings } = await import('../node/infrastructure/mysql/settings.mts')
  const directory = await mkdtemp(path.join(tmpdir(), 'matrix-secret-'))
  try {
    const filename = path.join(directory, 'mysql-password')
    await writeFile(filename, 'private-password\n')
    const env = { MATRIX_MYSQL_USER: 'matrix', MATRIX_MYSQL_PASSWORD_FILE: filename }
    const settings = readMysqlSettings(env)
    assert.equal(settings.password, 'private-password')
    assert.equal(settings.database, 'matrix')
    assert.equal(settings.port, 3306)
    assert.throws(() => readMysqlSettings({ ...env, MATRIX_MYSQL_PASSWORD: 'ambiguous' }), /PASSWORD/)
    assert.throws(() => readMysqlSettings({ ...env, MATRIX_MYSQL_PORT: '3306junk' }), /PORT/)
    const source = { SOURCE_MYSQL_HOST: 'source-db', SOURCE_MYSQL_USER: 'reader', SOURCE_MYSQL_PASSWORD: '' }
    assert.equal(readMysqlSettings(source, 'SOURCE_MYSQL').database, 'source_data')
    assert.equal(readMysqlSettings(source, 'SOURCE_MYSQL').host, 'source-db')
    assert.throws(() => readMysqlSettings({ SOURCE_MYSQL_USER: 'reader', SOURCE_MYSQL_PASSWORD: '' }, 'SOURCE_MYSQL'), /SOURCE_MYSQL_HOST/)
  } finally { await rm(directory, { recursive: true, force: true }) }
})

test('pool configuration preserves bigint, JSON and date values without enabling statement injection', async () => {
  const { createMysqlPool } = await import('../node/infrastructure/mysql/pool.mts')
  let options: PoolOptions = {}
  const marker = mysqlPool({})
  assert.equal(createMysqlPool({ host: 'mysql', port: 3306, user: 'matrix', password: 'secret', database: 'matrix', connectionLimit: 4 }, {
    createPool(value: PoolOptions) { options = value; return marker },
  }), marker)
  assert.equal(options.supportBigNumbers, true)
  assert.equal(options.bigNumberStrings, true)
  assert.equal(options.dateStrings, true)
  assert.equal(options.jsonStrings, true)
  assert.equal(options.multipleStatements, false)
  assert.equal(options.connectionLimit, 4)
})

function connectionFixture(responder: (sql: string, params: SqlValues) => unknown) {
  const calls: SqlCall[] = []
  const connection = {
    async execute(sql: string, params: SqlValues = []) { calls.push({ sql, params }); return [await responder(sql, params), []] },
    async query(sql: string, params: SqlValues = []) { return this.execute(sql, params) },
    async beginTransaction() { calls.push({ action: 'begin' }) },
    async commit() { calls.push({ action: 'commit' }) },
    async rollback() { calls.push({ action: 'rollback' }) },
    release() { calls.push({ action: 'release' }) },
  }
  return { connection, calls, pool: mysqlPool({ async getConnection() { return connection } }) }
}

test('catalog copy refuses populated destination without reading or changing source', async () => {
  const { copyCatalog } = await import('../scripts/copy_catalog.mts')
  const { pool, calls } = connectionFixture(sql => sql.includes('GET_LOCK') ? [{ acquired: 1 }] : sql.includes('FOR UPDATE') ? [{ id: 9 }] : [])
  let sourceReads = 0
  await assert.rejects(copyCatalog(mysqlPool({ async execute() { sourceReads++; return [[]] } }), pool), /empty/)
  assert.equal(sourceReads, 0)
  assert.ok(calls.some(call => call.action === 'rollback'))
  assert.ok(!calls.some(call => call.sql?.startsWith('INSERT')))
})

test('catalog copy preserves ids and nulls, binds source values and commits atomically', async () => {
  const { copyCatalog } = await import('../scripts/copy_catalog.mts')
  const { pool, calls } = connectionFixture(sql => sql.includes('GET_LOCK') ? [{ acquired: 1 }] : [])
  const sourceSql: string[] = []
  const source = { async execute(sql: string) { sourceSql.push(sql); return [[{ id: '27', name_table: 'contacts_27', info: null, count: '9007199254740993' }], []] } }
  assert.equal(await copyCatalog(mysqlPool(source), pool), 1)
  assert.equal(sourceSql.length, 1)
  assert.match(present(sourceSql[0]), /^SELECT .* FROM `data_base` ORDER BY `id`$/)
  const insert = calls.find(call => call.sql?.startsWith('INSERT'))
  assert.ok(insert?.sql)
  assert.equal(insert.params[0], '27')
  assert.equal(insert.params[3], null)
  assert.equal(insert.params[9], '9007199254740993')
  assert.ok(!insert.sql.includes('contacts_27'))
  assert.ok(calls.some(call => call.action === 'commit'))
  assert.ok(calls.some(call => call.sql?.includes('RELEASE_LOCK')))
})

test('catalog copy resolves old type names and registers distinct new types in the same transaction', async () => {
  const { copyCatalog } = await import('../scripts/copy_catalog.mts')
  const registry = new Map<string, {name: string; alias_for: string | null}>([['магазины', { name: 'Магазины', alias_for: 'Магазины и ритейл' }]])
  const { pool, calls } = connectionFixture((sql, [value]) => {
    const name = String(value)
    if (sql.includes('GET_LOCK')) return [{ acquired: 1 }]
    if (sql.startsWith('INSERT INTO `catalog_types`') && !registry.has(name.toLowerCase())) {
      registry.set(name.toLowerCase(), { name, alias_for: null })
    }
    if (sql.startsWith('SELECT `name`, `alias_for`')) {
      const row = registry.get(name.toLowerCase())
      return row ? [row] : []
    }
    return []
  })
  const source = { async execute() { return [[
    { id: '1', name_table: 'source_1', type: 'МАГАЗИНЫ' },
    { id: '2', name_table: 'source_2', type: '  Новый   тип  ' },
    { id: '3', name_table: 'source_3', type: 'новый тип' },
  ], []] } }
  assert.equal(await copyCatalog(mysqlPool(source), pool), 3)
  const inserted = calls.filter(call => call.sql?.startsWith('INSERT INTO `data_base`'))
  const columnList = present(inserted[0]?.sql?.match(/\(([^)]+)\)/)?.[1])
  const typeIndex = columnList.split(', ').indexOf('`type`')
  assert.deepEqual(inserted.map(call => present(call.params)[typeIndex]), ['Магазины и ритейл', 'Новый тип', 'Новый тип'])
  assert.deepEqual(calls.filter(call => call.sql?.startsWith('INSERT INTO `catalog_types`')).map(call => call.params),
    [['МАГАЗИНЫ'], ['Новый тип'], ['новый тип']])
  assert.ok(calls.some(call => call.action === 'commit'))
})

test('catalog copy rolls back all inserted rows on a later failure and releases its lock', async () => {
  const { copyCatalog } = await import('../scripts/copy_catalog.mts')
  let inserts = 0
  const { pool, calls } = connectionFixture(sql => {
    if (sql.includes('GET_LOCK')) return [{ acquired: 1 }]
    if (sql.startsWith('INSERT') && ++inserts === 2) throw new Error('write failed')
    return []
  })
  const source = { async execute() { return [[{ id: '1', name_table: 'one' }, { id: '2', name_table: 'two' }], []] } }
  await assert.rejects(copyCatalog(mysqlPool(source), pool), /write failed/)
  assert.ok(calls.some(call => call.action === 'rollback'))
  assert.ok(!calls.some(call => call.action === 'commit'))
  assert.ok(calls.some(call => call.sql?.includes('RELEASE_LOCK')))
})

test('migrations record versions once, skip applied files and reject checksum drift', async () => {
  const { runMigrations } = await import('../scripts/migrate.mts')
  const directory = await mkdtemp(path.join(tmpdir(), 'matrix-migrations-'))
  const versions: { version: string; checksum: string }[] = []
  const { pool, calls } = connectionFixture((sql, params) => {
    if (sql.includes('GET_LOCK')) return [{ acquired: 1 }]
    if (sql.startsWith('SELECT `version`')) return versions
    if (sql.startsWith('INSERT INTO `schema_migrations`')) versions.push({ version: String(params[0]), checksum: String(params[1]) })
    return []
  })
  try {
    await writeFile(path.join(directory, '001_test.sql'), 'CREATE TABLE `example` (`id` INT);')
    assert.deepEqual(await runMigrations(pool, { directory }), ['001_test.sql'])
    assert.deepEqual(await runMigrations(pool, { directory }), [])
    assert.equal(calls.filter(call => call.sql?.startsWith('CREATE TABLE `example`')).length, 1)
    await writeFile(path.join(directory, '001_test.sql'), 'CREATE TABLE `changed` (`id` INT);')
    await assert.rejects(runMigrations(pool, { directory }), /checksum/)
  } finally { await rm(directory, { recursive: true, force: true }) }
})

test('existing installations apply each control column migration once without rewriting data', async () => {
  const { runMigrations } = await import('../scripts/migrate.mts')
  const versions = await Promise.all(['001_operational.sql', '002_control.sql'].map(async version => ({
    version, checksum: createHash('sha256').update(await readFile(new URL(`../migrations/${version}`, import.meta.url))).digest('hex'),
  })))
  const { pool, calls } = connectionFixture((sql, params) => {
    if (sql.includes('GET_LOCK')) return [{ acquired: 1 }]
    if (sql.startsWith('SELECT `version`')) return versions
    if (sql.startsWith('INSERT INTO `schema_migrations`')) versions.push({ version: String(params[0]), checksum: String(params[1]) })
    return []
  })
  const applied = await runMigrations(pool)
  assert.ok(applied.includes('003_control_initiator.sql'))
  assert.ok(applied.includes('008_control_excel_fields.sql'))
  assert.deepEqual(await runMigrations(pool), [])
  const changes = calls.filter(call => call.sql?.startsWith('ALTER TABLE `control`'))
  assert.equal(changes.length, 1)
  assert.match(present(changes[0]?.sql), /^ALTER TABLE `control`\s+ADD COLUMN `initiator` VARCHAR\(255\) NULL AFTER `date_of_birth`$/)
  assert.equal(calls.filter(call => call.sql === 'EXECUTE matrix_control_excel_fields').length, 1)
})
