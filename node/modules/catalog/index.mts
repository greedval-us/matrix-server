import type { ModuleContext } from '../context.mts'
import { formatDatabaseCatalog, readDatabaseCatalog } from './catalog.mts'
import { sendStream } from '../../core/streams.mts'

export const catalogModule = {
  id: 'catalog',
  register({ server, settings, repository, loadService, rpc }: ModuleContext) {
    const readCatalog = repository
      ? async () => formatDatabaseCatalog(await repository.catalogRows())
      : () => readDatabaseCatalog(settings.databaseCatalogPath)
    server.addService(loadService('database_all.proto', 'database_all.DatabaseAll'), {
      streamDatabaseAll: rpc.stream('catalog', 'StreamDatabaseAll', call => sendStream(call, async function* () {
        const { databases } = await readCatalog()
        for (const database of databases) yield database.list
      })),
    })
  },
}
