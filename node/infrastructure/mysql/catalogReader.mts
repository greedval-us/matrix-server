import type { RowDataPacket } from 'mysql2/promise'
import type { FieldLabel, SourceMetadata } from '../../modules/search/searchSources.mts'
import { CATALOG_FIELDS } from '../../modules/workspace/resources.mts'
import { idValue } from '../../modules/workspace/resourcePolicy.mts'
import { quoted, type Execute } from './operationalSql.mts'

export class CatalogReader {
  private readonly execute: Execute
  constructor(execute: Execute) { this.execute = execute }

  async catalogRows() {
    return this.execute(`SELECT ${CATALOG_FIELDS.map(quoted).join(', ')} FROM \`data_base\` ORDER BY \`id\``)
  }

  async searchFieldLabels() {
    return this.execute<(FieldLabel & RowDataPacket)[]>('SELECT `field_key`, `label` FROM `search_field_labels`')
  }

  async searchSourceMetadata(databaseIds: readonly (string | number)[]) {
    const ids = [...new Set(databaseIds.map(id => idValue(String(id), 'data_base')))]
    if (!ids.length) return []
    return this.execute<(SourceMetadata & RowDataPacket)[]>(`SELECT \`id\`, \`name_table\`, \`name\`, \`info\` FROM \`data_base\` WHERE \`id\` IN (${ids.map(() => '?').join(', ')})`, ids)
  }
}
