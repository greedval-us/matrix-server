import type { UnaryHandler } from '../../core/rpcTypes.mts'
import { requireResource } from './resourcePolicy.mts'
import type { ModuleContext } from '../context.mts'

export const workspaceModule = {
  id: 'workspace',
  register({ server, repository, loadService, rpc }: ModuleContext) {
    if (!repository) throw new Error('Workspace requires an operational repository')
    const unary = <M extends 'ListRows' | 'GetRow' | 'CreateRow' | 'UpdateRow' | 'DeleteRow'>(method: M, action: UnaryHandler<M>) =>
      rpc.unary('workspace', method, action, 'admin')
    server.addService(loadService('workspace.proto', 'matrix.workspace.v1.Workspace'), {
      listRows: unary('ListRows', ({ request }) => repository.list(requireResource(request.resource), { limit: request.limit || 100, offset: request.offset })),
      getRow: unary('GetRow', ({ request }) => repository.get(requireResource(request.resource), request.id)),
      createRow: unary('CreateRow', ({ request }) => repository.create(requireResource(request.resource), request.values)),
      updateRow: unary('UpdateRow', ({ request }) => repository.update(requireResource(request.resource), request.id, request.values)),
      deleteRow: unary('DeleteRow', ({ request }) => repository.delete(requireResource(request.resource), request.id)),
    })
  },
}
