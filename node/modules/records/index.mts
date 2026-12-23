import type { ModuleContext } from '../context.mts'
import { ControlRepository } from './repository.mts'
import { ControlFileStore } from './file-store.mts'
import { RecordsService } from './service.mts'

export const recordsModule = {
  id: 'records',
  register({ server, settings, pool, controlRepository, fileStore, loadService, rpc }: ModuleContext) {
    const repository = controlRepository ?? (pool && new ControlRepository(pool))
    if (!repository) throw new Error('Records require an operational MySQL connection')
    const service = new RecordsService(repository, fileStore ?? new ControlFileStore(settings.recordsFileDirectory))
    server.addService(loadService('records.proto', 'matrix.records.v1.Records'), {
      getCapabilities: rpc.unary('records', 'GetCapabilities', () => service.capabilities()),
      listRecords: rpc.unary('records', 'ListRecords', ({ request }) => repository.list(request)),
      listFiles: rpc.unary('records', 'ListFiles', async ({ request }) => ({ files: await repository.listFiles(request.id) })),
      createRecord: rpc.unary('records', 'CreateRecord', ({ request }) => repository.create(request.values)),
      updateRecord: rpc.unary('records', 'UpdateRecord', ({ request }) =>
        repository.update(request.id, request.values, request.expected_values)),
      deleteRecord: rpc.unary('records', 'DeleteRecord', ({ request }) => repository.delete(request.id)),
      uploadFiles: rpc.unary('records', 'UploadFiles', call => service.upload(call)),
      downloadFile: rpc.stream('records', 'DownloadFile', call => service.download(call)),
      removeFile: rpc.unary('records', 'RemoveFile', ({ request }) => service.remove(request)),
    })
  },
}
