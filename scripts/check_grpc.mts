#!/usr/bin/env node
import { readFile } from 'node:fs/promises'

import grpc from '@grpc/grpc-js'
import { loadServiceConstructor } from '../node/core/protos.mts'

import type { BaseSearchesClient } from '../.cache/proto/base_search/BaseSearches.ts'
import type { DatabaseAllClient } from '../.cache/proto/database_all/DatabaseAll.ts'
import type { IndexStatusResponse__Output as IndexStatus } from '../.cache/proto/base_search/IndexStatusResponse.ts'
import type { SearchResult__Output as SearchResult } from '../.cache/proto/base_search/SearchResult.ts'

import { SEARCH_FIELDS } from '../node/modules/search/normalization.mts'

const supportedFields = new Set<string>(SEARCH_FIELDS)

function parseArgs(argv: readonly string[]) {
  const result = {
    endpoint: process.env.MATRIX_GRPC_ENDPOINT ?? '127.0.0.1:50051',
    field: '',
    value: '',
    limit: 10,
  }
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index]
    const value = argv[index + 1]
    if (key === '--endpoint' && value) result.endpoint = value
    else if (key === '--field' && value) result.field = value
    else if (key === '--value' && value) result.value = value
    else if (key === '--limit' && value) result.limit = Number.parseInt(value, 10)
    else throw new Error(`Unknown or incomplete argument: ${key}`)
    index += 1
  }
  if (result.field && !supportedFields.has(result.field)) {
    throw new Error(`Unsupported field: ${result.field}`)
  }
  if (Boolean(result.field) !== Boolean(result.value)) {
    throw new Error('--field and --value must be provided together')
  }
  return result
}

function isSearch(client: grpc.Client): client is BaseSearchesClient {
  return 'getIndexStatus' in client && typeof client.getIndexStatus === 'function'
    && 'streamSearch' in client && typeof client.streamSearch === 'function'
}

function isCatalog(client: grpc.Client): client is DatabaseAllClient {
  return 'streamDatabaseAll' in client && typeof client.streamDatabaseAll === 'function'
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const apiKey = (process.env.MATRIX_API_KEY ?? '').trim()
  if (!apiKey) throw new Error('Set MATRIX_API_KEY before running this check')
  const Search = loadServiceConstructor('base_search.proto', 'base_search.BaseSearches')
  const Catalog = loadServiceConstructor('database_all.proto', 'database_all.DatabaseAll')
  const caPath = (process.env.MATRIX_GRPC_TLS_CA ?? '').trim()
  const credentials = caPath
    ? grpc.credentials.createSsl(await readFile(caPath))
    : grpc.credentials.createInsecure()
  const client: grpc.Client = new Search(args.endpoint, credentials)
  const databaseClient: grpc.Client = new Catalog(args.endpoint, credentials)
  if (!isSearch(client) || !isCatalog(databaseClient)) {
    client.close()
    databaseClient.close()
    throw new Error('Missing gRPC search or catalog method')
  }
  const metadata = new grpc.Metadata()
  metadata.set('x-api-key', apiKey)

  const status = await new Promise<IndexStatus>((resolve, reject) => {
    client.getIndexStatus({}, metadata, (error, response) => {
      if (error) reject(error)
      else if (!response) reject(new Error('Missing index status response'))
      else resolve(response)
    })
  })
  console.log(`[grpc:status] status=${status.status} shards=${status.indexed_shards}/${status.total_shards} progress=${status.progress_percent}%`)
  let databaseCount = 0
  const catalog = databaseClient.streamDatabaseAll({ request: 'catalog' }, metadata)
  await new Promise<void>((resolve, reject) => {
    catalog.on('data', () => { databaseCount += 1 })
    catalog.on('error', reject)
    catalog.on('end', resolve)
  })
  console.log(`[grpc:catalog] databases=${databaseCount}`)
  if (!args.field) {
    client.close()
    databaseClient.close()
    return
  }

  const startedAt = performance.now()
  const stream = client.streamSearch({ [args.field]: args.value, limit: args.limit }, metadata)
  let rows = 0
  let sampleSource = ''
  let sampleFieldCount = 0
  let suggestions = 0
  await new Promise<void>((resolve, reject) => {
    stream.on('data', (message: SearchResult) => {
      if (message.object_data) {
        rows += 1
        if (!sampleSource) {
          sampleSource = message.object_data.source_name
          sampleFieldCount = Object.keys(message.object_data.fields ?? {}).length
        }
      }
      if (message.object_add_search) suggestions += message.object_add_search.item.length
      if (message.meta) {
        console.log(`[grpc:search] hits=${message.meta.total_hits} returned=${message.meta.returned_hits} manticore=${message.meta.took_ms}ms partial=${message.meta.partial}`)
      }
    })
    stream.on('error', reject)
    stream.on('end', resolve)
  })
  console.log(
    `[grpc:complete] rows=${rows} sample_source=${sampleSource || '-'} `
    + `sample_fields=${sampleFieldCount} suggestions=${suggestions} `
    + `elapsed=${Math.round(performance.now() - startedAt)}ms`,
  )
  client.close()
  databaseClient.close()
}

main().catch((error) => {
  console.error(`[grpc:check] ${error.details || error.message}`)
  process.exitCode = 1
})
