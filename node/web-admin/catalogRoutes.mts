import type { IncomingMessage, ServerResponse } from 'node:http'
import type { createCatalogEditor } from './catalog.mts'
import type { createFieldLabelEditor } from './field-labels.mts'
import type { createCatalogImporter } from './catalog-import.mts'
import { readImportUpload } from './import-upload.mts'
import { HttpError, errorCode, invalidBody, invalidFilter, json, readFilters, readJson } from './http.mts'

const maxCatalogBody = 400 * 1024

export interface CatalogServices {
  catalogEditor: ReturnType<typeof createCatalogEditor>
  fieldLabelEditor: ReturnType<typeof createFieldLabelEditor>
  importCatalog: ReturnType<typeof createCatalogImporter> | null
}

function pagination(query: string) {
  const { q = '', page = '1' } = readFilters(query, ['q', 'page'])
  if (!/^[1-9][0-9]{0,8}$/.test(page)) throw invalidFilter()
  return { query: q, page: Number(page) }
}

export function createCatalogRoutes({ catalogEditor, fieldLabelEditor, importCatalog }: CatalogServices) {
  let importing = false

  async function catalog(request: IncomingMessage, response: ServerResponse, path: string, query: string) {
    const { method } = request
    if (path === '/api/catalog/import') {
      if (method !== 'POST') throw new HttpError(405, 'Метод запроса недоступен.')
      readFilters(query, [])
      if (!importCatalog) throw new HttpError(503, 'Для импорта требуется настроить запись в базу источника.')
      if (importing) throw new HttpError(409, 'Уже выполняется импорт. Дождитесь его завершения.')
      const importId = request.headers['x-matrix-import-id']
      if (typeof importId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(importId)) throw invalidBody()
      importing = true
      try {
        const { metadata, files } = await readImportUpload(request)
        return json(response, 201, await importCatalog(metadata, files, importId))
      } finally {
        importing = false
      }
    }
    if (path === '/api/catalog/types') {
      readFilters(query, [])
      if (method === 'GET') return json(response, 200, { types: await catalogEditor.listTypes() })
      if (method === 'POST') {
        const { name } = await readJson(request, 'name')
        try {
          return json(response, 201, { type: await catalogEditor.createType(name) })
        } catch (error) {
          if (errorCode(error) === 6) throw new HttpError(409, 'Такое название уже есть в справочнике. Выберите существующий тип.')
          throw error
        }
      }
      throw new HttpError(405, 'Метод запроса недоступен.')
    }
    if (path === '/api/catalog' && method === 'GET') {
      return json(response, 200, await catalogEditor.list(pagination(query)))
    }
    const match = /^\/api\/catalog\/([1-9][0-9]{0,9})$/.exec(path)
    if (match) {
      const [, id = ''] = match
      if (Number(id) > 4_294_967_295) throw invalidBody()
      if (method === 'GET') return json(response, 200, { row: await catalogEditor.get(id) })
      if (method === 'POST') {
        const { changes } = await readJson(request, 'changes', maxCatalogBody)
        return json(response, 200, { row: await catalogEditor.update(id, changes) })
      }
    } else if (path !== '/api/catalog') throw new HttpError(404, 'Страница не найдена.')
    throw new HttpError(405, 'Метод запроса недоступен.')
  }

  async function fieldLabels(request: IncomingMessage, response: ServerResponse, path: string, query: string) {
    if (path === '/api/field-labels') {
      if (request.method !== 'GET') throw new HttpError(405, 'Метод запроса недоступен.')
      return json(response, 200, await fieldLabelEditor.list(pagination(query)))
    }
    const match = /^\/api\/field-labels\/([^/]+)$/.exec(path)
    if (!match?.[1]) throw new HttpError(404, 'Страница не найдена.')
    if (request.method !== 'POST') throw new HttpError(405, 'Метод запроса недоступен.')
    readFilters(query, [])
    let key
    try { key = decodeURIComponent(match[1]) }
    catch { throw invalidBody() }
    const { label } = await readJson(request, 'label')
    const row = await fieldLabelEditor.update(key, label).catch(error => {
      if (errorCode(error) === 5) throw new HttpError(404, 'Поле поиска не найдено.')
      throw error
    })
    return json(response, 200, { row })
  }

  return { catalog, fieldLabels }
}
