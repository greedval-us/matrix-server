import { createHash, randomBytes } from 'node:crypto'
import { DeviceAuthorization } from './device-authorization.mjs'
import { AccessAnalytics } from './access-analytics.mjs'
import { AccessLogReader } from './access-log.mjs'
import { unavailable, validateId, validateLabel } from './access-policy.mjs'

export class DeviceAccessRepository {
  constructor(pool, { now = Date.now } = {}) {
    this.pool = pool
    this.authorization = new DeviceAuthorization(pool, now)
    const execute = this.execute.bind(this)
    this.journal = new AccessLogReader(execute)
    this.statistics = new AccessAnalytics(execute)
  }

  authorize(claim) { return this.authorization.authorize(claim) }
  logs(id) { return this.journal.logs(id) }
  logPage(options) { return this.journal.logPage(options) }
  analytics(from, owner, result) { return this.statistics.read(from, owner, result) }

  async execute(sql, parameters = []) {
    try { const [result] = await this.pool.execute(sql, parameters); return result }
    catch { throw unavailable() }
  }

  async issue(label) {
    label = validateLabel(label)
    const apiKey = `mxk_${randomBytes(32).toString('base64url')}`
    const keyDigest = createHash('sha256').update(apiKey).digest()
    const result = await this.execute('INSERT INTO `access_keys` (`label`, `key_digest`) VALUES (?, ?)', [label, keyDigest])
    const id = BigInt.asUintN(64, BigInt(result.insertId)).toString()
    return { id, label, apiKey }
  }

  async list() {
    return await this.execute('SELECT `id`, `label`, `created_at`, `activated_at`, `revoked_at` FROM `access_keys` ORDER BY `id` DESC')
  }

  async rename(id, label) {
    validateId(id)
    label = validateLabel(label)
    const result = await this.execute('UPDATE `access_keys` SET `label` = ? WHERE `id` = CAST(? AS UNSIGNED)', [label, id])
    if (result.affectedRows) return { id, label }
    const [key] = await this.execute('SELECT `label` FROM `access_keys` WHERE `id` = CAST(? AS UNSIGNED)', [id])
    return key ? { id, label: key.label } : null
  }

  async revoke(id) {
    const result = await this.execute('UPDATE `access_keys` SET `revoked_at` = CURRENT_TIMESTAMP(3) WHERE `id` = ? AND `revoked_at` IS NULL', [validateId(id)])
    return { id, revoked: result.affectedRows === 1 }
  }
}
