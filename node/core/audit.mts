export interface LogEntry {
  module: string
  method: string
  statusCode: number
  durationMs: number
  accessKeyId?: string | null | undefined
  searchFields?: string[]
  searchHadMatches?: boolean
}

export interface AuditOptions {
  warn?: (message: string) => void
  maximumPending?: number
}
type LogSink = { appendLog(entry: LogEntry): Promise<void> }

export function createAuditLog(repository: LogSink | undefined, { warn = message => console.warn(message), maximumPending = 1000 }: AuditOptions = {}) {
  const pending = new Set<Promise<void>>()
  return {
    record(metadata: LogEntry) {
      if (!repository) return
      if (pending.size >= maximumPending) { warn('[matrix] operational log queue is full'); return }
      const operation = Promise.resolve().then(() => repository.appendLog(metadata))
        .catch(() => warn('[matrix] could not persist request metadata'))
        .finally(() => pending.delete(operation))
      pending.add(operation)
    },
    async close() { await Promise.allSettled([...pending]) },
  }
}
