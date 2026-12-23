import assert from 'node:assert/strict'
import grpc from '@grpc/grpc-js'
import protoLoader from '@grpc/proto-loader'
import { fileURLToPath } from 'node:url'
import type { RecordsClient } from '../.cache/proto/matrix/records/v1/Records.ts'
import type { ReleasesClient } from '../.cache/proto/matrix/releases/v1/Releases.ts'
import type { WorkspaceClient } from '../.cache/proto/matrix/workspace/v1/Workspace.ts'
import type { BaseSearchesClient } from '../.cache/proto/base_search/BaseSearches.ts'
import type { DatabaseAllClient } from '../.cache/proto/database_all/DatabaseAll.ts'
import type { Server } from 'node:http'

export function listeningPort(server: Server) {
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  return address.port
}

function connect(file: string, name: string, endpoint: string, oneofs = false): grpc.Client {
  const definition = protoLoader.loadSync(fileURLToPath(new URL(`../protos/${file}.proto`, import.meta.url)),
    { keepCase: true, longs: String, defaults: true, oneofs })
  let value: grpc.GrpcObject[string] = grpc.loadPackageDefinition(definition)
  for (const key of name.split('.')) {
    if (typeof value === 'function' || 'format' in value) throw new Error('Invalid gRPC package')
    const child: grpc.GrpcObject[string] | undefined = value[key]
    assert.ok(child, 'Missing gRPC package member ' + key)
    value = child
  }
  assert.ok(typeof value === 'function')
  return new value(endpoint, grpc.credentials.createInsecure())
}

function hasRecords(client: grpc.Client): client is RecordsClient {
  return ['getCapabilities', 'listRecords', 'listFiles', 'createRecord', 'updateRecord', 'deleteRecord',
    'downloadFile', 'removeFile', 'uploadFiles'].every(key => typeof Reflect.get(client, key) === 'function')
}
function hasReleases(client: grpc.Client): client is ReleasesClient {
  return 'getLatest' in client && typeof client.getLatest === 'function'
    && 'download' in client && typeof client.download === 'function'
}
function hasWorkspace(client: grpc.Client): client is WorkspaceClient {
  return ['listRows', 'getRow', 'createRow', 'updateRow', 'deleteRow'].every(key => typeof Reflect.get(client, key) === 'function')
}
function hasSearch(client: grpc.Client): client is BaseSearchesClient {
  return 'streamSearch' in client && typeof client.streamSearch === 'function'
    && 'getIndexStatus' in client && typeof client.getIndexStatus === 'function'
}
function hasCatalog(client: grpc.Client): client is DatabaseAllClient {
  return 'streamDatabaseAll' in client && typeof client.streamDatabaseAll === 'function'
}

export function recordsClient(endpoint: string) {
  const client = connect('records', 'matrix.records.v1.Records', endpoint, true)
  assert.ok(hasRecords(client))
  return client
}
export function releasesClient(endpoint: string) {
  const client = connect('releases', 'matrix.releases.v1.Releases', endpoint, true)
  assert.ok(hasReleases(client))
  return client
}
export function workspaceClient(endpoint: string) {
  const client = connect('workspace', 'matrix.workspace.v1.Workspace', endpoint)
  assert.ok(hasWorkspace(client))
  return client
}
export function searchClient(endpoint: string, oneofs = false) {
  const client = connect('base_search', 'base_search.BaseSearches', endpoint, oneofs)
  assert.ok(hasSearch(client))
  return client
}
export function catalogClient(endpoint: string) {
  const client = connect('database_all', 'database_all.DatabaseAll', endpoint)
  assert.ok(hasCatalog(client))
  return client
}
