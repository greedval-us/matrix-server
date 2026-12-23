import type { Pool, ResultSetHeader, RowDataPacket } from 'mysql2/promise'
import type { DeviceClaim } from '../../core/auth.mts'
import { createHash, randomBytes } from 'node:crypto'
import { DeviceAuthorization } from './device-authorization.mts'
import { AccessAnalytics } from './access-analytics.mts'
import { AccessLogReader } from './access-log.mts'
import { unavailable, validateId, validateLabel } from './access-policy.mts'

type DevicePool = Pick<Pool, 'execute' | 'getConnection'>
export type AccessQuery = <T extends object>(sql: string, parameters: (string | number)[]) => Promise<T[]>
interface AccessKey {
  id: string
  label: string
  created_at: string
  activated_at: string | null
  revoked_at: string | null
}

export class DeviceAccessRepository {
  private readonly pool: DevicePool
  private readonly authorization: DeviceAuthorization
  private readonly journal: AccessLogReader
  private readonly statistics: AccessAnalytics

  constructor(pool: DevicePool, { now = Date.now } = {}) {
    this.pool = pool
    this.authorization = new DeviceAuthorization(pool, now)
    const execute: AccessQuery = <T extends object>(sql: string, parameters: (string | number)[]) =>
      this.execute<(T & RowDataPacket)[]>(sql, parameters)
    this.journal = new AccessLogReader(execute)
    this.statistics = new AccessAnalytics(execute)
  }

  authorize(claim: DeviceClaim) { return this.authorization.authorize(claim) }
  logs(id: string) { return this.journal.logs(id) }
  logPage(options?: Parameters<AccessLogReader['logPage']>[0]) { return this.journal.logPage(options) }
  analytics(from: string, owner?: string, result?: string) { return this.statistics.read(from, owner, result) }

  async execute<T extends RowDataPacket[] | ResultSetHeader>(sql: string, parameters: (string | number | Buffer)[] = []) {
    try { const [result] = await this.pool.execute<T>(sql, parameters); return result }
    catch { throw unavailable() }
  }

  async issue(label: string) {
    label = validateLabel(label)
    const apiKey = `mxk_${randomBytes(32).toString('base64url')}`
    const keyDigest = createHash('sha256').update(apiKey).digest()
    const result = await this.execute<ResultSetHeader>('INSERT INTO `access_keys` (`label`, `key_digest`) VALUES (?, ?)', [label, keyDigest])
    const id = BigInt.asUintN(64, BigInt(result.insertId)).toString()
    return { id, label, apiKey }
  }

  async list() {
    return await this.execute<(AccessKey & RowDataPacket)[]>('SELECT `id`, `label`, `created_at`, `activated_at`, `revoked_at` FROM `access_keys` ORDER BY `id` DESC')
  }

  async rename(id: string, label: string) {
    validateId(id)
    label = validateLabel(label)
    const result = await this.execute<ResultSetHeader>('UPDATE `access_keys` SET `label` = ? WHERE `id` = CAST(? AS UNSIGNED)', [label, id])
    if (result.affectedRows) return { id, label }
    const [key] = await this.execute<({ label: string } & RowDataPacket)[]>('SELECT `label` FROM `access_keys` WHERE `id` = CAST(? AS UNSIGNED)', [id])
    return key ? { id, label: key.label } : null
  }

  async revoke(id: string) {
    const result = await this.execute<ResultSetHeader>('UPDATE `access_keys` SET `revoked_at` = CURRENT_TIMESTAMP(3) WHERE `id` = ? AND `revoked_at` IS NULL', [validateId(id)])
    return { id, revoked: result.affectedRows === 1 }
  }
}
