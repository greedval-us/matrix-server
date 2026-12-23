import { fileURLToPath } from 'node:url'
import grpc from '@grpc/grpc-js'
import protoLoader from '@grpc/proto-loader'

export function loadServiceConstructor(fileName: string, serviceName: string) {
  const definition = protoLoader.loadSync(fileURLToPath(new URL(`../../protos/${fileName}`, import.meta.url)), {
    keepCase: true, longs: String, enums: String, defaults: true, oneofs: true,
  })
  let value: grpc.GrpcObject[string] = grpc.loadPackageDefinition(definition)
  for (const key of serviceName.split('.')) {
    if (typeof value === 'function' || 'format' in value) throw new Error(`Invalid service path: ${serviceName}`)
    const next: grpc.GrpcObject[string] | undefined = value[key]
    if (!next) throw new Error(`Unknown service: ${serviceName}`)
    value = next
  }
  if (typeof value !== 'function') throw new Error(`Expected a gRPC service: ${serviceName}`)
  return value
}

export function loadService(fileName: string, serviceName: string) {
  return loadServiceConstructor(fileName, serviceName).service
}
