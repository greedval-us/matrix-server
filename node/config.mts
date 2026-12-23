import path from 'node:path'
import { positiveInteger, readSecret } from './core/environment.mts'
import { readMysqlSettings } from './infrastructure/mysql/settings.mts'
import { findModule } from './modules/index.mts'

export type Settings = ReturnType<typeof readSettings>

function readModuleIds(environment: NodeJS.ProcessEnv) {
  const configured = environment.MATRIX_MODULES ?? 'search,catalog,releases'
  const ids = configured.split(',').map(id => id.trim()).filter(Boolean)
  if (!ids.length || new Set(ids).size !== ids.length || ids.some(id => !findModule(id))) {
    throw new Error('MATRIX_MODULES contains an unknown or duplicate module')
  }
  return Object.freeze(ids)
}

function readAuthentication(environment: NodeJS.ProcessEnv) {
  const authMode = (environment.MATRIX_AUTH_MODE ?? 'shared').trim()
  if (authMode !== 'shared' && authMode !== 'device') throw new Error('MATRIX_AUTH_MODE must be shared or device')
  const apiKey = readSecret(environment, 'MATRIX_API_KEY', 'key') ?? ''
  if (authMode === 'shared' && !apiKey) throw new Error('MATRIX_API_KEY must be configured')
  return { authMode, apiKey } as const
}

function readAccessSettings(environment: NodeJS.ProcessEnv) {
  const { authMode, apiKey } = readAuthentication(environment)
  const moduleIds = readModuleIds(environment)
  const mysql = environment.MATRIX_MYSQL_HOST ? readMysqlSettings(environment) : null
  if (authMode === 'device' && !mysql) throw new Error('Device authorization requires operational MySQL')
  if (moduleIds.some(id => ['workspace', 'records'].includes(id)) && !mysql) throw new Error('workspace/records modules require operational MySQL (MATRIX_MYSQL_HOST)')
  const adminApiKey = readSecret(environment, 'MATRIX_ADMIN_API_KEY', 'key') ?? ''
  if (moduleIds.includes('workspace') && !adminApiKey) throw new Error('MATRIX_ADMIN_API_KEY is required by the workspace module')
  if (adminApiKey && adminApiKey === apiKey) throw new Error('MATRIX_ADMIN_API_KEY must be different from MATRIX_API_KEY')
  return { apiKey, adminApiKey, authMode, moduleIds, mysql }
}

function readTransport(environment: NodeJS.ProcessEnv, authMode: 'device' | 'shared') {
  const tlsCertPath = (environment.MATRIX_GRPC_TLS_CERT ?? '').trim()
  const tlsKeyPath = (environment.MATRIX_GRPC_TLS_KEY ?? '').trim()
  if (Boolean(tlsCertPath) !== Boolean(tlsKeyPath)) throw new Error('MATRIX_GRPC_TLS_CERT and MATRIX_GRPC_TLS_KEY must be configured together')
  if (authMode === 'device' && !tlsCertPath) throw new Error('Device authorization requires TLS')
  return {
    tlsCertPath, tlsKeyPath,
    grpcHost: environment.MATRIX_GRPC_HOST ?? '127.0.0.1',
    grpcPort: positiveInteger(environment, 'MATRIX_GRPC_PORT', 50051, 65535),
  }
}

function readSearchSettings(environment: NodeJS.ProcessEnv) {
  return {
    manticoreUrl: String(environment.MANTICORE_URL ?? 'http://127.0.0.1:9308').replace(/\/+$/, ''),
    manticoreTable: environment.MANTICORE_TABLE ?? 'matrix_records',
    indexStatePath: path.resolve(environment.MANTICORE_INDEX_STATE ?? 'data/state/indexer.json'),
    databaseCatalogPath: path.resolve(environment.MATRIX_DATABASE_CATALOG ?? 'data/state/database-catalog.json'),
    searchPageSize: positiveInteger(environment, 'MATRIX_SEARCH_PAGE_SIZE', environment.MATRIX_MAX_RESULTS ?? 1000, 10_000),
    maxQueryTimeMs: positiveInteger(environment, 'MATRIX_MAX_QUERY_TIME_MS', 5000, 60_000),
    maxConcurrentSearches: positiveInteger(environment, 'MATRIX_MAX_CONCURRENT_SEARCHES', 16, 256),
  }
}

export function readSettings(environment = process.env) {
  const access = readAccessSettings(environment)
  return Object.freeze({
    ...access,
    ...readTransport(environment, access.authMode),
    ...readSearchSettings(environment),
    recordsFileDirectory: path.resolve(environment.MATRIX_RECORDS_FILE_DIR ?? 'data/files'),
    releasesDirectory: path.resolve(environment.MATRIX_RELEASES_DIR ?? 'data/releases'),
  })
}
