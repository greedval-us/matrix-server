import type grpc from '@grpc/grpc-js'
import type { Dependencies } from '../node/modules/context.mts'
import type { RecordsClient } from '../.cache/proto/matrix/records/v1/Records.ts'
import type { WorkspaceClient } from '../.cache/proto/matrix/workspace/v1/Workspace.ts'
import type { BaseSearchesClient } from '../.cache/proto/base_search/BaseSearches.ts'

type Repository = NonNullable<Dependencies['repository']>
// Modules in these integration tests only use the injected methods.
export function operational(repository: Partial<Repository>): Repository {
  const unexpected = () => { throw new Error('Unexpected repository operation') }
  return {
    list: unexpected, get: unexpected, create: unexpected, update: unexpected, delete: unexpected,
    catalogRows: unexpected, searchFieldLabels: async () => [], searchSourceMetadata: async () => [],
    appendLog: unexpected, ...repository,
  }
}

export function rpcError(error: unknown): error is grpc.ServiceError {
  return error instanceof Error && 'code' in error && 'details' in error && typeof error.details === 'string'
}

type Client = RecordsClient & WorkspaceClient & BaseSearchesClient
type Method = 'listRows' | 'createRow' | 'getIndexStatus' | 'getCapabilities' | 'listRecords' | 'listFiles' |
  'createRecord' | 'updateRecord' | 'deleteRecord' | 'removeFile'
type Input<K extends Method> = Parameters<Client[K]>[0]
type Output<K extends Method> = NonNullable<Parameters<Parameters<Client[K]>[1]>[1]>

// Node gRPC exposes several overloads per method. Select the deadline-aware form.
type Invoke<K extends Method> = (request: Input<K>, metadata: grpc.Metadata, options: grpc.CallOptions, callback: grpc.requestCallback<Output<K>>) => grpc.ClientUnaryCall
export type Invokers = { [M in Method]: Invoke<M> }
export function unary<K extends Method>(client: Pick<Invokers, K>, method: K, request: Input<K>, metadata: grpc.Metadata, timeout: number) {
  return new Promise<Output<K>>((resolve, reject) =>
    client[method](request, metadata, { deadline: Date.now() + timeout }, (error, result) => {
      if (error) reject(error)
      else if (!result) reject(new Error('Missing gRPC response'))
      else resolve(result)
    }))
}

export type Request<K extends Method> = Input<K>
