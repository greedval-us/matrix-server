import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Writable } from 'node:stream'
import grpc from '@grpc/grpc-js'
import type { SearchRequest__Output } from '../.cache/proto/base_search/SearchRequest.ts'

export function apiMetadata(key: string) {
  const metadata = new grpc.Metadata()
  metadata.set('x-api-key', key)
  return metadata
}

interface Identity { metadata?: grpc.Metadata; getPath?(): string }

function surface<Request>(request: Request, identity: Identity) {
  const unexpected = () => assert.fail('Unexpected transport operation')
  return {
    request, cancelled: false, metadata: identity.metadata ?? new grpc.Metadata(),
    getPath: identity.getPath ?? unexpected,
    getHost: unexpected, getAuthContext: unexpected, getPeer: unexpected,
    getDeadline: unexpected, sendMetadata: unexpected, getMetricsRecorder: unexpected,
  }
}

export function unaryCall<Request>(request: Request, identity: Identity = {}) {
  return Object.assign(new EventEmitter(), surface(request, identity))
}

export function outputCall<Request>(request: Request, identity: Identity, consume: (frame: unknown) => void) {
  const stream = new Writable({
    objectMode: true,
    write(frame: unknown, _encoding, done) { consume(frame); done() },
  })
  return Object.assign(stream, surface(request, identity))
}

export function searchCall(identity: Identity = {}, number = '') {
  const request: SearchRequest__Output = {
    number, mail: '', snils: '', inn: '', passport: '', fio: '', date_of_birth: '',
    telegram: '', vk: '', facebook: '', imsi: '', imei: '', grz: '', vin: '', limit: 0, supports_large_results: false,
  }
  return outputCall(request, identity, () => assert.fail('Unexpected search result'))
}
