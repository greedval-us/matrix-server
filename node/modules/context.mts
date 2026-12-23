import type grpc from '@grpc/grpc-js'
import type { RecordPool } from './records/recordDatabase.mts'
import type { Settings } from '../config.mts'
import type { AuditOptions } from '../core/audit.mts'
import type { DeviceRepository } from '../core/auth.mts'
import type { loadService } from '../core/protos.mts'
import type { createRpcHandlers } from '../core/rpc.mts'
import type { LogEntry } from '../core/audit.mts'
import type { CatalogRow } from './catalog/catalog.mts'
import type { SourceMetadata, FieldLabel } from './search/searchSources.mts'
import type { Resource, Values } from './workspace/resourcePolicy.mts'
import type { AttachmentStorage } from './records/recordAttachments.mts'
import type { ControlRepository } from './records/repository.mts'

interface WorkspaceRow { id: string; values: Values }

export interface WorkspaceRepository {
  list(resource: Resource, page: { limit: number; offset: number }): Promise<{ rows: WorkspaceRow[]; total: string }>
  get(resource: Resource, id: string): Promise<WorkspaceRow>
  create(resource: Resource, values: Values): Promise<WorkspaceRow>
  update(resource: Resource, id: string, values: Values): Promise<WorkspaceRow>
  delete(resource: Resource, id: string): Promise<{ deleted: boolean }>
}

export interface CatalogRepository {
  catalogRows(): Promise<CatalogRow[]>
  searchFieldLabels(): Promise<FieldLabel[]>
  searchSourceMetadata(ids: readonly (string | number)[]): Promise<SourceMetadata[]>
}

export interface Dependencies {
  repository?: WorkspaceRepository & CatalogRepository & { appendLog(entry: LogEntry): Promise<void> }
  controlRepository?: Pick<ControlRepository, 'list' | 'get' | 'listFiles' | 'create' | 'update' | 'delete' | 'addFiles' | 'getFile' | 'removeFile'>
  deviceRepository?: DeviceRepository
  auditOptions?: AuditOptions
  fileStore?: AttachmentStorage
}

export interface ModuleContext {
  server: grpc.Server
  settings: Settings
  repository: Dependencies['repository']
  pool: RecordPool | undefined
  controlRepository: Dependencies['controlRepository']
  fileStore: Dependencies['fileStore']
  loadService: typeof loadService
  rpc: ReturnType<typeof createRpcHandlers>
}
