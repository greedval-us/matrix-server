import { present } from './expectValue.mts'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { readSettings } from '../node/config.mts'

const environment = { MATRIX_API_KEY: 'search-test-key' }

test('local default uses portable state paths and existing read-only modules', () => {
  const settings = readSettings(environment)
  assert.deepEqual(settings.moduleIds, ['search', 'catalog', 'releases'])
  assert.equal(settings.mysql, null)
  assert.equal(settings.indexStatePath, path.resolve('data/state/indexer.json'))
})

test('workspace needs its own key and operational MySQL', () => {
  const env = { ...environment, MATRIX_MODULES: 'search,catalog,workspace' }
  assert.throws(() => readSettings(env), /MYSQL|MySQL/)
  const database = { ...env, MATRIX_MYSQL_HOST: 'mysql', MATRIX_MYSQL_USER: 'matrix', MATRIX_MYSQL_PASSWORD: 'db-secret', MATRIX_MYSQL_DATABASE: 'matrix' }
  assert.throws(() => readSettings(database), /ADMIN_API_KEY/)
  assert.throws(() => readSettings({ ...database, MATRIX_ADMIN_API_KEY: environment.MATRIX_API_KEY }), /different/)
  const settings = readSettings({ ...database, MATRIX_ADMIN_API_KEY: 'admin-test-key' })
  assert.equal(present(settings.mysql).host, 'mysql')
  assert.equal(present(settings.mysql).database, 'matrix')
})

test('configuration rejects unknown modules and malformed numeric limits', () => {
  assert.throws(() => readSettings({ ...environment, MATRIX_MODULES: 'search,arbitrary' }), /module/)
  assert.throws(() => readSettings({ ...environment, MATRIX_GRPC_PORT: '50051trailing' }), /MATRIX_GRPC_PORT/)
  assert.throws(() => readSettings({ ...environment, MATRIX_SEARCH_PAGE_SIZE: '0' }), /MATRIX_SEARCH_PAGE_SIZE/)
})

test('release downloads are enabled by default and can run without MySQL', () => {
  assert.ok(readSettings(environment).moduleIds.includes('releases'))
  const settings = readSettings({ ...environment, MATRIX_MODULES: 'releases', MATRIX_RELEASES_DIR: 'data/client-builds' })
  assert.equal(settings.mysql, null)
  assert.equal(settings.releasesDirectory, path.resolve('data/client-builds'))
})

test('API and migration settings preserve the same MySQL password bytes', async () => {
  const { readMysqlSettings } = await import('../node/infrastructure/mysql/settings.mts')
  const env = { ...environment, MATRIX_MYSQL_HOST: 'mysql', MATRIX_MYSQL_USER: 'matrix', MATRIX_MYSQL_PASSWORD: ' padded secret ' }
  assert.equal(present(readSettings(env).mysql).password, readMysqlSettings(env).password)
  assert.equal(present(readSettings(env).mysql).password, ' padded secret ')
})

test('keys may be read from secret files without ambiguous precedence', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'matrix-settings-'))
  try {
    const secret = path.join(directory, 'api-key')
    await writeFile(secret, 'file-key\n')
    assert.equal(readSettings({ MATRIX_API_KEY_FILE: secret }).apiKey, 'file-key')
    assert.throws(() => readSettings({ ...environment, MATRIX_API_KEY_FILE: secret }), /both|together/)
  } finally { await rm(directory, { recursive: true, force: true }) }
})

test('module names are trimmed, validated once and kept in configured order', () => {
  const ids = readSettings({ ...environment, MATRIX_MODULES: ' releases , search , ' }).moduleIds
  assert.deepEqual(ids, ['releases', 'search'])
  assert.ok(Object.isFrozen(ids))
  for (const configured of ['search, search', ', ,', 'constructor']) {
    assert.throws(() => readSettings({ ...environment, MATRIX_MODULES: configured }), /MATRIX_MODULES/)
  }
})

test('search limits honor the explicit size before its legacy fallback and enforce upper bounds', () => {
  const legacy = { ...environment, MATRIX_MAX_RESULTS: '2048' }
  assert.equal(readSettings(legacy).searchPageSize, 2048)
  assert.equal(readSettings({ ...legacy, MATRIX_SEARCH_PAGE_SIZE: '10000' }).searchPageSize, 10000)
  for (const [key, value] of Object.entries({
    MATRIX_SEARCH_PAGE_SIZE: '10001', MATRIX_GRPC_PORT: '65536',
    MATRIX_MAX_CONCURRENT_SEARCHES: '257', MATRIX_MAX_QUERY_TIME_MS: '60001',
  })) assert.throws(() => readSettings({ ...environment, [key]: value }), new RegExp(key))
})

test('secret files trim API keys but keep password spaces and drop only the trailing line ending', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'matrix-secret-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const filename = path.join(directory, 'secret')
  await writeFile(filename, ' padded \r\n')
  const env = { MATRIX_API_KEY_FILE: filename, MATRIX_MYSQL_HOST: 'mysql', MATRIX_MYSQL_USER: 'app', MATRIX_MYSQL_PASSWORD_FILE: filename }
  const settings = readSettings(env)
  assert.equal(settings.apiKey, 'padded')
  assert.equal(present(settings.mysql).password, ' padded ')
  assert.throws(() => readSettings({ ...env, MATRIX_MYSQL_PASSWORD: '' }), /PASSWORD/)
  assert.throws(() => readSettings({ ...env, MATRIX_MYSQL_PORT: '03306' }), /PORT/)
  assert.throws(() => readSettings({ ...env, MATRIX_GRPC_TLS_CERT: 'cert' }), /together/)
})
