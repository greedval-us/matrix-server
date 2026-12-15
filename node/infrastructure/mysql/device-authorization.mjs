import grpc from '@grpc/grpc-js'
import { ApplicationError } from '../../core/errors.mjs'
import { unavailable } from './access-policy.mjs'

export class DeviceAuthorization {
  constructor(pool, now) {
    this.pool = pool
    this.now = now
  }

  async authorize({ keyDigest, deviceKey, nonce, expiresAt }) {
    let connection
    let transactionOpen = false
    let discardConnection = false
    try {
      connection = await this.pool.getConnection()
      transactionOpen = true
      await connection.beginTransaction()
      const [[key]] = await connection.execute(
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
        if (error?.code === 'ER_DUP_ENTRY') return null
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
      if (transactionOpen) {
        try { await connection.rollback() }
        catch { discardConnection = true }
      }
      if (discardConnection) {
        try { connection.destroy() } catch {}
      } else connection?.release()
    }
  }
}
