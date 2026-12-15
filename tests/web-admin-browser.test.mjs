import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setImmediate as flush } from 'node:timers/promises'
import test from 'node:test'

// Keep the controller test tied to real element IDs while using a local session and no browser globals.
function adminDocument() {
  const html = readFileSync(new URL('../node/web-admin/public/index.html', import.meta.url), 'utf8')
  const element = () => ({
    hidden: true, value: '', dataset: {}, rows: [], classList: { toggle() {} },
    focus() {}, reset() {}, append() {}, setAttribute() {}, replaceChildren() {},
    querySelectorAll() { return [] },
    addEventListener(name, handler) { this[name] = handler },
  })
  const nodes = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(([, id]) => [id, element()]))
  const byId = id => {
    assert.ok(nodes.has(id), `Missing admin element: ${id}`)
    return nodes.get(id)
  }
  const sections = ['catalog', 'field-labels', 'analytics'].map(name => {
    const node = byId(name + '-view')
    node.dataset.dashboardView = name
    return node
  })
  byId('dashboard').querySelectorAll = () => sections
  return { getElementById: byId, createElement: element, createDocumentFragment: element }
}

test('switching admin views cancels the outgoing list and logout resets all controllers', async t => {
  const document = adminDocument()
  const byId = document.getElementById
  globalThis.document = document
  t.after(() => { delete globalThis.document })
  const catalog = Promise.withResolvers()
  let catalogSignal
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, { method, signal }) => {
    const path = url.split('?')[0]
    requests.push(method + ' ' + path)
    if (method === 'DELETE') return new Response(null, { status: 204 })
    if (path === '/api/session') return Response.json({ authenticated: true })
    if (path === '/api/keys') return Response.json({ keys: [] })
    if (path === '/api/logs') return Response.json({ logs: [] })
    if (path === '/api/catalog') {
      catalogSignal = signal
      return catalog.promise
    }
    if (path === '/api/field-labels') return Response.json({
      rows: [{ field_key: 'mail', label: 'Mail' }], total: 1, page: 1, pageSize: 25,
    })
    throw new Error('Unexpected admin request')
  })
  await import('../node/web-admin/public/admin.js')
  await flush()
  assert.equal(byId('dashboard').hidden, false)
  byId('show-catalog').click()
  assert.equal(catalogSignal.aborted, false)
  byId('show-field-labels').click()
  assert.equal(catalogSignal.aborted, true)
  catalog.resolve(Response.json({ rows: [{ id: '1' }], total: 1, page: 1, pageSize: 25 }))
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
