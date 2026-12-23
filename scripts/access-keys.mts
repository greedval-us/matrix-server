import { DeviceAccessRepository } from '../node/infrastructure/mysql/device-access.mts'
import { createMysqlPool } from '../node/infrastructure/mysql/pool.mts'
import { readMysqlSettings } from '../node/infrastructure/mysql/settings.mts'

function parseAction([action, ...args]: string[]) {
  if (action === 'list' && args.length === 0) return { action } as const
  if ((action === 'issue' || action === 'revoke' || action === 'logs') && args.length === 1 && args[0] !== undefined) {
    return { action, argument: args[0] } as const
  }
  return undefined
}

const command = parseAction(process.argv.slice(2))
if (!command) {
  console.error('Usage: access-keys.mts issue <label> | list | revoke <id> | logs <id>')
  process.exitCode = 1
} else {
  let pool
  try {
    pool = createMysqlPool(readMysqlSettings())
    const repository = new DeviceAccessRepository(pool)
    const result = command.action === 'list' ? await repository.list() : await repository[command.action](command.argument)
    console.log(JSON.stringify(result))
  } catch (error) {
    console.error(error && typeof error === 'object' && 'code' in error && error.code === 3 ? 'Invalid access key request' : 'Access key operation failed; check MySQL configuration and migrations')
    process.exitCode = 1
  } finally {
    await pool?.end()
  }
}
