import type { IncomingMessage, ServerResponse } from 'node:http'
import { createAccessRoutes, type AdminRepository } from './accessRoutes.mts'
import { createCatalogRoutes, type CatalogServices } from './catalogRoutes.mts'
import { HttpError, invalidBody, json, validOrigin, readJson, publicError } from './http.mts'
import { readFile } from 'node:fs/promises'
import { createLoginLimiter, createSessions, isPasswordHash, isValidPassword, verifyPassword } from './auth.mts'

export type { AdminRepository }

interface AdminOptions extends CatalogServices {
  repository: AdminRepository
  passwordHash: string
  now?: () => number
}

const files = new Map<string, [string, string]>([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/admin.css', ['admin.css', 'text/css; charset=utf-8']],
])
// Serve only the modules used by the dashboard, never arbitrary paths in the build directory.
for (const name of [
  'admin', 'responses', 'presentation', 'pagedList', 'fieldLabels',
  'access', 'accessJournal', 'accessDialogs', 'analytics', 'analyticsView', 'analyticsCsv',
  'catalog', 'catalogTypes', 'catalogEditor', 'catalogForm',
]) {
  files.set('/' + name + '.js', [name + '.js', 'text/javascript; charset=utf-8'])
}
const headers = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; font-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
}

export function createWebAdminHandler({ repository, catalogEditor, fieldLabelEditor, importCatalog, passwordHash, now = Date.now }: AdminOptions) {
  if (!isPasswordHash(passwordHash)) throw new Error('Invalid web admin password hash')
  const sessions = createSessions(now)
  const reserveLogin = createLoginLimiter(now)
  const { catalog, fieldLabels } = createCatalogRoutes({ catalogEditor, fieldLabelEditor, importCatalog })
  const access = createAccessRoutes(repository, now)

  async function session(request: IncomingMessage, response: ServerResponse) {
    const cookie = request.headers.cookie
    if (request.method === 'GET') return json(response, 200, { authenticated: sessions.authenticated(cookie) })
    if (request.method === 'DELETE') {
      response.writeHead(204, { 'Set-Cookie': sessions.end(cookie) })
      return response.end()
    }
    if (request.method !== 'POST') throw new HttpError(405, 'Метод запроса недоступен.')
    const { password } = await readJson(request, 'password')
    if (!isValidPassword(password)) throw invalidBody()
    const attempt = reserveLogin(request.socket.remoteAddress || '')
    if (attempt.retryAfter !== undefined) {
      response.setHeader('Retry-After', attempt.retryAfter)
      throw new HttpError(429, 'Слишком много попыток входа. Попробуйте позже.')
    }
    let accepted = false
    try { accepted = await verifyPassword(password, passwordHash) }
    finally { attempt.finish(accepted) }
    if (!accepted) throw new HttpError(401, 'Неверный пароль.')
    response.setHeader('Set-Cookie', sessions.start(cookie))
    return json(response, 200, { authenticated: true })
  }

  return async function handle(request: IncomingMessage, response: ServerResponse) {
    for (const [name, value] of Object.entries(headers)) response.setHeader(name, value)
    try {
      const url = request.url ?? '/'
      const separator = url.indexOf('?')
      const path = separator < 0 ? url : url.slice(0, separator)
      const query = separator < 0 ? '' : url.slice(separator + 1)
      const { method } = request
      const asset = files.get(path)
      if (asset && (method === 'GET' || method === 'HEAD')) {
        const [filename, contentType] = asset
        const root = filename.endsWith('.js') ? '../../build/admin/' : './public/'
        const body = await readFile(new URL(root + filename, import.meta.url))
        response.writeHead(200, { 'Content-Type': contentType, 'Content-Length': body.length })
        return response.end(method === 'GET' ? body : undefined)
      }
      if ((method === 'POST' || method === 'DELETE') && !validOrigin(request)) {
        throw new HttpError(403, 'Источник запроса не подтверждён.')
      }
      if (path === '/api/session') return await session(request, response)
      const catalogPath = path === '/api/catalog' || path.startsWith('/api/catalog/')
      const fieldLabelsPath = path === '/api/field-labels' || path.startsWith('/api/field-labels/')
      if (!catalogPath && !fieldLabelsPath && path !== '/api/keys' && !path.startsWith('/api/keys/') && path !== '/api/logs' && path !== '/api/analytics') {
        throw new HttpError(404, 'Страница не найдена.')
      }
      if (!sessions.authenticated(request.headers.cookie)) throw new HttpError(401, 'Войдите в веб-админку.')
      if (catalogPath) return await catalog(request, response, path, query)
      if (fieldLabelsPath) return await fieldLabels(request, response, path, query)
      return await access(request, response, path, query)
    } catch (error) {
      if (response.destroyed || response.writableEnded) return
      if (response.headersSent) return response.destroy()
      const { status, message } = publicError(error)
      if (!request.complete) response.setHeader('Connection', 'close')
      json(response, status, { error: message })
    }
  }
}
