import type grpc from '@grpc/grpc-js'
import type { BaseSearchesHandlers } from '../../.cache/proto/base_search/BaseSearches.ts'
import type { DatabaseAllHandlers } from '../../.cache/proto/database_all/DatabaseAll.ts'
import type { RecordsHandlers } from '../../.cache/proto/matrix/records/v1/Records.ts'
import type { ReleasesHandlers } from '../../.cache/proto/matrix/releases/v1/Releases.ts'
import type { WorkspaceHandlers } from '../../.cache/proto/matrix/workspace/v1/Workspace.ts'

// Drop grpc-js's untyped string index so a method name selects its generated wire types.
type Named<T> = { [K in keyof T as string extends K ? never : K]: T[K] }
type Methods = Named<BaseSearchesHandlers & DatabaseAllHandlers & RecordsHandlers & ReleasesHandlers & WorkspaceHandlers>
export type StreamMethod = { [M in keyof Methods]: Parameters<Methods[M]>['length'] extends 1 ? M : never }[keyof Methods]
export type UnaryMethod = Exclude<keyof Methods, StreamMethod>
export type Call<M extends keyof Methods> = Parameters<Methods[M]>[0]
type Response<M extends UnaryMethod> = Parameters<Methods[M]>[1] extends grpc.sendUnaryData<infer R> ? R : never
export type UnaryHandler<M extends UnaryMethod> =
  (call: Call<M>) => Response<M> | Promise<Response<M>>
export type Callback<M extends UnaryMethod> = grpc.sendUnaryData<Response<M>>
export interface SearchObservers {
  onSearchFields(fields: string[]): void
  onSearchComplete(hadMatches: boolean): void
}
