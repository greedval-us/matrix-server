import { searchModule } from './search/index.mts'
import { catalogModule } from './catalog/index.mts'
import { workspaceModule } from './workspace/index.mts'
import { recordsModule } from './records/index.mts'
import { releasesModule } from './releases/index.mts'

// Add a feature module here; config validation and bootstrap share this registry.
export const modules = Object.freeze([searchModule, catalogModule, workspaceModule, recordsModule, releasesModule])

const byId = new Map(modules.map(module => [module.id, module]))
export const findModule = (id: string) => byId.get(id)
