import { createFieldLabels } from '../node/web-admin/public/fieldLabels.ts'
import type { Guard, RequestOptions } from '../node/web-admin/public/contracts.ts'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setImmediate as flush } from 'node:timers/promises'
import test from 'node:test'

class AdminElement {
  localName = ''
  hidden = true
  disabled = false
  value = ''
  textContent = ''
  dataset: Record<string, string> = {}
  rows: AdminElement[] = []
  classList = { toggle() {} }
  focus() {}
  reset() {}
  append() {}
  setAttribute() {}
  replaceChildren() {}
  querySelectorAll(): AdminElement[] { return [] }
  private listeners = new Map<string, () => void | Promise<void>>()
  addEventListener(name: string, handler: () => void | Promise<void>) { this.listeners.set(name, handler) }
  click() {
    const handler = this.listeners.get('click')
    assert.ok(handler)
    return handler()
  }
}

// Keep the controller test tied to real element IDs while using a local session and no browser globals.
function adminDocument() {
  const html = readFileSync(new URL('../node/web-admin/public/index.html', import.meta.url), 'utf8')
  const element = () => new AdminElement()
  const nodes = new Map<string, AdminElement>()
  for (const [, tag, id] of html.matchAll(/<(\w+)[^>]*?\sid="([^"]+)"/g)) {
    assert.ok(tag && id)
    const node = element()
    node.localName = tag
    nodes.set(id, node)
  }
  const byId = (id: string) => {
    const node = nodes.get(id)
    assert.ok(node, `Missing admin element: ${id}`)
    return node
  }
  const sections = ['catalog', 'field-labels', 'analytics'].map(name => {
    const node = byId(name + '-view')
    node.dataset.dashboardView = name
    return node
  })
  byId('dashboard').querySelectorAll = () => sections
  return { getElementById: byId, createElement: element, createDocumentFragment: element }
}

function installDocument(t: test.TestContext) {
  const document = adminDocument()
  const byId = document.getElementById
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document')
  Object.defineProperty(globalThis, 'document', { configurable: true, value: document })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'document', previous)
    else Reflect.deleteProperty(globalThis, 'document')
  })
  return byId
}

test('switching admin views cancels the outgoing list and logout resets all controllers', async t => {
  const byId = installDocument(t)
  const catalog = Promise.withResolvers<Response>()
  let catalogSignal: AbortSignal | undefined
  const requests: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, { method, signal }: RequestInit) => {
    const path = url.split('?')[0]
    requests.push(method + ' ' + path)
    if (method === 'DELETE') return new Response(null, { status: 204 })
    if (path === '/api/session') return Response.json({ authenticated: true })
    if (path === '/api/keys') return Response.json({ keys: [] })
    if (path === '/api/logs') return Response.json({ logs: [], nextCursor: null })
    if (path === '/api/catalog') {
      assert.ok(signal)
      catalogSignal = signal
      return catalog.promise
    }
    if (path === '/api/field-labels') return Response.json({
      rows: [{ field_key: 'mail', label: 'Mail' }], total: 1, page: 1, pageSize: 25,
    })
    throw new Error('Unexpected admin request')
  })
  await import('../node/web-admin/public/admin.ts')
  await flush()
  assert.equal(byId('dashboard').hidden, false)
  byId('show-catalog').click()
  assert.ok(catalogSignal)
  assert.equal(catalogSignal.aborted, false)
  byId('show-field-labels').click()
  assert.equal(catalogSignal.aborted, true)
  catalog.resolve(Response.json({ rows: [{ id: '1', name_table: 'old' }], total: 1, page: 1, pageSize: 25 }))
  await flush()
  assert.equal(byId('catalog-table').hidden, true)
  assert.equal(byId('field-label-table').hidden, false)
  await byId('logout').click()
  assert.equal(byId('login').hidden, false)
  assert.equal(byId('field-label-table').hidden, true)
  assert.equal(byId('analytics-export').disabled, true)
  assert.deepEqual(requests, ['GET /api/session', 'GET /api/keys', 'GET /api/logs',
    'GET /api/catalog', 'GET /api/field-labels', 'DELETE /api/session'])
})

test('paged lists recover after the last page shrinks and ignore stale responses', async t => {
  const byId = installDocument(t)
  const session = new AbortController()
  const deferred = Promise.withResolvers<unknown>()
  const urls: string[] = []
  let first: AbortSignal | undefined
  const labels = createFieldLabels({
    sessionSignal: () => session.signal,
    async authenticatedRequest<T>(guard: Guard<T>, url: string, options: RequestOptions = {}) {
      urls.push(url)
      const page = Number(new URL(url, 'http://localhost').searchParams.get('page'))
      if (urls.length === 1) first = options.signal
      const payload: unknown = urls.length === 1 ? await deferred.promise : {
        rows: page === 2 ? [{ field_key: 'key', label: 'Label' }] : [], total: 11, page, pageSize: 10,
      }
      assert.ok(guard(payload))
      return payload
    },
  })
  const stale = labels.refresh(1)
  await labels.refresh(3)
  assert.ok(first?.aborted)
  assert.deepEqual(urls, ['/api/field-labels?page=1', '/api/field-labels?page=3', '/api/field-labels?page=2'])
  assert.equal(byId('field-label-count').textContent, '11–11 из 11')
  deferred.resolve({ rows: [], total: 0, page: 1, pageSize: 10 })
  await stale
  assert.equal(byId('field-label-table').hidden, false)
  assert.equal(byId('field-label-count').textContent, '11–11 из 11')
  assert.equal(byId('field-label-next').disabled, true)
  labels.reset()
  assert.equal(byId('field-label-count').textContent, '')
})
