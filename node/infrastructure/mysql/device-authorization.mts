import type { Pool, RowDataPacket } from 'mysql2/promise'
import type { DeviceClaim } from '../../core/auth.mts'
import grpc from '@grpc/grpc-js'
import { ApplicationError } from '../../core/errors.mts'
import { unavailable } from './access-policy.mts'

export class DeviceAuthorization {
  private readonly pool: Pick<Pool, 'getConnection'>
  private readonly now: () => number

  constructor(pool: Pick<Pool, 'getConnection'>, now: () => number) {
    this.pool = pool
    this.now = now
  }

  async authorize({ keyDigest, deviceKey, nonce, expiresAt }: DeviceClaim) {
    let connection
    let transactionOpen = false
    let discardConnection = false
    try {
      connection = await this.pool.getConnection()
      transactionOpen = true
      await connection.beginTransaction()
      const [[key]] = await connection.execute<(RowDataPacket & { id: string; device_key: Buffer | null })[]>(
        'SELECT `id`, `device_key` FROM `access_keys` WHERE `key_digest` = ? AND `revoked_at` IS NULL FOR UPDATE', [keyDigest],
      )
      const now = this.now()
      if (!key || expiresAt < now) return null
      if (key.device_key && !key.device_key.equals(deviceKey)) {
        const error = new ApplicationError(grpc.status.PERMISSION_DENIED, 'API key is already bound to another device')
        Object.defineProperty(error, 'accessKeyId', { value: String(key.id) })
        throw error
      }
      try {
        await connection.execute('INSERT INTO `access_key_nonces` (`access_key_id`, `nonce`, `expires_at`) VALUES (?, ?, ?)', [key.id, nonce, expiresAt])
      } catch (error) {
        if (error && typeof error === 'object' && 'code' in error && error.code === 'ER_DUP_ENTRY') return null
        throw error
      }
      if (!key.device_key) {
        await connection.execute('UPDATE `access_keys` SET `device_key` = ?, `activated_at` = CURRENT_TIMESTAMP(3) WHERE `id` = ?', [deviceKey, key.id])
      }
      await connection.execute('DELETE FROM `access_key_nonces` WHERE `access_key_id` = ? AND `expires_at` < ? ORDER BY `expires_at` LIMIT 128', [key.id, now])
      await connection.commit()
      transactionOpen = false
      return String(key.id)
    } catch (error) {
      if (error instanceof ApplicationError) throw error
      throw unavailable()
    } finally {
      if (transactionOpen && connection) {
        try { await connection.rollback() }
        catch { discardConnection = true }
      }
      if (discardConnection && connection) {
        try { connection.destroy() } catch {}
      } else connection?.release()
    }
  }
}
