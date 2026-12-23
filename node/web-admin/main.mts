import { readFile } from 'node:fs/promises'
import { createServer } from 'node:https'
import { BlockList, isIP } from 'node:net'
import { DeviceAccessRepository } from '../infrastructure/mysql/device-access.mts'
import { createMysqlPool } from '../infrastructure/mysql/pool.mts'
import { readMysqlSettings } from '../infrastructure/mysql/settings.mts'
import { OperationalRepository } from '../infrastructure/mysql/repository.mts'
import { createWebAdminHandler } from './app.mts'
import { createCatalogEditor } from './catalog.mts'
import { createFieldLabelEditor } from './field-labels.mts'
import { createCatalogImporter } from './catalog-import.mts'
import { createCatalogGuard } from '../modules/catalog/guard.mts'

function configuredNetworks(value: string) {
  if (!value.trim()) return null
  const networks = new BlockList()
  networks.addSubnet('127.0.0.0', 8, 'ipv4')
  networks.addAddress('::1', 'ipv6')
  for (const network of value.split(',')) {
    const parts = network.trim().split('/')
    const [address = '', prefix = ''] = parts
    const version = isIP(address)
    if (parts.length !== 2 || !version || !/^\d{1,3}$/.test(prefix) || Number(prefix) > (version === 4 ? 32 : 128)) {
      throw new Error('Invalid MATRIX_WEB_ADMIN_ALLOWED_CIDRS')
    }
    networks.addSubnet(address, Number(prefix), version === 4 ? 'ipv4' : 'ipv6')
  }
  return networks
}

function isoTimestamp(value: string): string
function isoTimestamp(value: string | null): string | null
function isoTimestamp(value: string | null) {
  return value !== null ? value.replace(' ', 'T') + 'Z' : null
}

async function main() {
  const e = process.env
  const host = e.MATRIX_WEB_ADMIN_HOST ?? '0.0.0.0'
  const port = Number(e.MATRIX_WEB_ADMIN_PORT ?? 8443)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid admin port')
  const networks = configuredNetworks(e.MATRIX_WEB_ADMIN_ALLOWED_CIDRS ?? '')
  if (!e.MATRIX_WEB_ADMIN_TLS_CERT || !e.MATRIX_WEB_ADMIN_TLS_KEY || !e.MATRIX_WEB_ADMIN_PASSWORD_HASH_FILE) {
    throw new Error('Missing web admin TLS or password files')
  }
  const [cert, key, passwordHash] = await Promise.all([
    readFile(e.MATRIX_WEB_ADMIN_TLS_CERT),
    readFile(e.MATRIX_WEB_ADMIN_TLS_KEY),
    readFile(e.MATRIX_WEB_ADMIN_PASSWORD_HASH_FILE, 'utf8'),
  ])

  const pool = createMysqlPool(readMysqlSettings())
  const sourcePool = e.IMPORT_MYSQL_USER?.trim() ? createMysqlPool(readMysqlSettings(e, 'IMPORT_MYSQL')) : null
  const closePools = () => Promise.all([pool.end(), sourcePool?.end()])
  // The connection event is emitted by the underlying callback-based pool.
  pool.pool.on('connection', connection => connection.query("SET time_zone = '+00:00'", error => {
    if (error) connection.destroy()
  }))
  try {
    await pool.execute('SELECT `access_keys`.`id`, `access_key_logs`.`access_key_id` FROM `access_keys`, `access_key_logs` LIMIT 0')
    await pool.execute('SELECT `name`, `alias_for` FROM `catalog_types` LIMIT 0')
    await pool.execute('SELECT `field_key`, `label` FROM `search_field_labels` LIMIT 0')
    const keys = new DeviceAccessRepository(pool)
    const repository: import('./app.mts').AdminRepository = {
      async list() {
        return (await keys.list()).map(row => ({
          ...row,
          created_at: isoTimestamp(row.created_at),
          activated_at: isoTimestamp(row.activated_at),
          revoked_at: isoTimestamp(row.revoked_at),
        }))
      },
      async logPage(filters) {
        const page = await keys.logPage(filters)
        return { ...page, logs: page.logs.map(row => ({ ...row, created_at: isoTimestamp(row.created_at) })) }
      },
      analytics: (from, owner, result) => keys.analytics(from, owner, result),
      issue: label => keys.issue(label),
      rename: (id, label) => keys.rename(id, label),
      revoke: id => keys.revoke(id),
    }
    const operations = new OperationalRepository(pool)
    const catalogEditor = createCatalogEditor(operations)
    const fieldLabelEditor = createFieldLabelEditor(operations)
    const importCatalog = sourcePool && createCatalogImporter({
      pool, sourcePool, catalogGuard: createCatalogGuard(e.MATRIX_DATABASE_CATALOG ?? 'data/state/database-catalog.json'),
    })
    const handler = createWebAdminHandler({ repository, catalogEditor, fieldLabelEditor, importCatalog, passwordHash: passwordHash.trim() })
    const server = createServer({ cert, key, minVersion: 'TLSv1.2', requestTimeout: 6 * 60 * 60 * 1000,
      headersTimeout: 10_000, keepAliveTimeout: 5000, maxHeaderSize: 8192 }, handler)
    server.setTimeout(120_000)
    if (networks) server.on('connection', socket => {
      const address = socket.remoteAddress ?? ''
      const version = isIP(address)
      if (!version || !networks.check(address, version === 4 ? 'ipv4' : 'ipv6')) socket.destroy()
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, host, () => { server.off('error', reject); resolve() })
    })
    console.log('[matrix-web-admin] HTTPS ready')

    let closing = false
    const close = () => {
      if (closing) return
      closing = true
      const timeout = setTimeout(() => server.closeAllConnections(), 5000)
      timeout.unref()
      server.close(() => {
        clearTimeout(timeout)
        void closePools().catch(() => { process.exitCode = 1 })
      })
    }
    process.on('SIGINT', close)
    process.on('SIGTERM', close)
  } catch (error) {
    await closePools()
    throw error
  }
}

main().catch(() => {
  console.error('[matrix-web-admin] startup failed; check HTTPS, secrets, and database tables')
  process.exitCode = 1
})
