import type { Pool } from 'mysql2/promise'
import type { Settings } from './config.mts'
import type { Dependencies } from './modules/context.mts'
import grpc from '@grpc/grpc-js'
import { createAuthorizer } from './core/auth.mts'
import { createAuditLog } from './core/audit.mts'
import { createRpcHandlers } from './core/rpc.mts'
import { loadService } from './core/protos.mts'
import { findModule } from './modules/index.mts'
import { createCatalogGuard } from './modules/catalog/guard.mts'

export async function createApplication(settings: Settings, dependencies: Dependencies & { pool?: Pool } = {}) {
  let pool = dependencies.pool
  let repository = dependencies.repository
  try {
    if (!repository && settings.mysql) {
      if (!pool) {
        const { createMysqlPool } = await import('./infrastructure/mysql/pool.mts')
        pool = createMysqlPool(settings.mysql)
      }
      const { OperationalRepository } = await import('./infrastructure/mysql/repository.mts')
      await pool.execute('SELECT 1')
      repository = new OperationalRepository(pool, { catalogGuard: createCatalogGuard(settings.databaseCatalogPath) })
    }
    let deviceRepository = dependencies.deviceRepository
    if (settings.authMode === 'device' && !deviceRepository) {
      if (!pool) throw new Error('Device authorization requires an operational MySQL connection')
      await pool.execute('SELECT `access_key_logs`.`search_fields`, `access_key_logs`.`search_had_matches` FROM `access_keys`, `access_key_nonces`, `access_key_logs` LIMIT 0')
      const { DeviceAccessRepository } = await import('./infrastructure/mysql/device-access.mts')
      deviceRepository = new DeviceAccessRepository(pool)
    }
    const server = new grpc.Server({
      'grpc.max_receive_message_length': 1024 * 1024,
      'grpc.max_send_message_length': 32 * 1024 * 1024,
      'grpc.keepalive_time_ms': 60_000,
      'grpc.keepalive_timeout_ms': 10_000,
    })
    const audit = createAuditLog(repository, dependencies.auditOptions)
    const rpc = createRpcHandlers({ authorize: createAuthorizer(settings, { deviceRepository }), audit })
    for (const id of settings.moduleIds) {
      const module = findModule(id)
      if (!module) throw new Error(`Unknown module: ${id}`)
      module.register({ server, settings, repository, pool, controlRepository: dependencies.controlRepository, fileStore: dependencies.fileStore, loadService, rpc })
    }
    let closing: Promise<void> | undefined
    return {
      server,
      close() {
        closing ??= (async () => {
          await new Promise<void>(resolve => {
            const timeout = setTimeout(() => server.forceShutdown(), 15_000)
            server.tryShutdown(() => { clearTimeout(timeout); resolve() })
          })
          await audit.close()
          if (pool) await pool.end()
        })()
        return closing
      },
    }
  } catch (error) {
    if (pool) await pool.end()
    throw error
  }
}
