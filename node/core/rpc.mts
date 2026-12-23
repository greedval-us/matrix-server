import type { EventEmitter } from 'node:events'
import { performance } from 'node:perf_hooks'
import grpc from '@grpc/grpc-js'
import { toRpcError } from './errors.mts'

import type { Access, AuthCall } from './auth.mts'
import type { LogEntry } from './audit.mts'
import type { Call, Callback, SearchObservers, StreamMethod, UnaryHandler, UnaryMethod } from './rpcTypes.mts'

interface RpcDependencies {
  authorize(call: AuthCall, access: Access): Promise<{ accessKeyId: string } | void>
  audit: { record(entry: LogEntry): void }
}

export function createRpcHandlers({ authorize, audit }: RpcDependencies) {
  function completion(module: string, method: string) {
    const started = performance.now()
    let accessKeyId: string | undefined
    let identityResolved = false
    let terminal: Pick<LogEntry, 'statusCode' | 'durationMs'> | undefined
    let recorded = false
    let searchFields: string[] | undefined
    let searchHadMatches: boolean | undefined
    const personalSearch = module === 'search' && method === 'StreamSearch'

    function record() {
      if (recorded || !terminal || !identityResolved) return
      recorded = true
      const metadata: LogEntry = { module, method, ...terminal }
      if (accessKeyId) metadata.accessKeyId = accessKeyId
      if (searchFields?.length) {
        metadata.searchFields = searchFields
        if (terminal.statusCode === grpc.status.OK && typeof searchHadMatches === 'boolean') {
          metadata.searchHadMatches = searchHadMatches
        }
      }
      audit.record(metadata)
    }

    return {
      async identify(call: AuthCall, access: Access) {
        try { accessKeyId = (await authorize(call, access))?.accessKeyId }
        catch (error) {
          if (error && typeof error === 'object' && 'code' in error && error.code === grpc.status.PERMISSION_DENIED
            && 'accessKeyId' in error && typeof error.accessKeyId === 'string') accessKeyId = error.accessKeyId
          throw error
        } finally {
          identityResolved = true
          record()
        }
      },
      searchObservers(): SearchObservers | undefined {
        if (!personalSearch || !accessKeyId) return undefined
        return {
          onSearchFields: fields => { searchFields = fields },
          onSearchComplete: hadMatches => { searchHadMatches = hadMatches },
        }
      },
      finish(statusCode: grpc.status) {
        terminal ??= { statusCode, durationMs: Math.max(0, Math.round(performance.now() - started)) }
        record()
      },
    }
  }
  return {
    unary<M extends UnaryMethod>(module: string, method: M, handler: UnaryHandler<M>, access: Access = 'search') {
      return async (call: Call<M>, callback: Callback<M>) => {
        const request = completion(module, method)
        // Audit the transport outcome even when a pending database operation outlives the call.
        const cancel = () => request.finish(grpc.status.CANCELLED)
        const events: EventEmitter = call
        events.once?.('cancelled', cancel)
        try {
          await request.identify(call, access)
          if (call.cancelled) return cancel()
          const response = await handler(call)
          if (call.cancelled) return cancel()
          callback(null, response)
          request.finish(grpc.status.OK)
        } catch (error) {
          if (call.cancelled) return cancel()
          const safe = toRpcError(error)
          callback(safe)
          request.finish(safe.code)
        } finally {
          events.off?.('cancelled', cancel)
        }
      }
    },
    stream<M extends StreamMethod>(module: string, method: M,
      handler: (call: Call<M>, observers: SearchObservers | undefined) => Promise<void>, access: Access = 'search') {
      return async (call: Call<M>) => {
        const request = completion(module, method)
        call.once('finish', () => request.finish(grpc.status.OK))
        call.once('cancelled', () => request.finish(grpc.status.CANCELLED))
        call.once('close', () => request.finish(grpc.status.CANCELLED))
        call.once('error', (error: grpc.ServerErrorResponse) => request.finish(error.code ?? grpc.status.INTERNAL))
        try {
          await request.identify(call, access)
          if (call.cancelled || call.destroyed) {
            request.finish(grpc.status.CANCELLED)
            return
          }
          await handler(call, request.searchObservers())
        } catch (error) {
          const safe = toRpcError(error)
          request.finish(safe.code)
          call.emit('error', safe)
        }
      }
    },
  }
}
