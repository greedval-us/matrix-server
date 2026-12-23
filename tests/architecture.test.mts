import assert from 'node:assert/strict'
import { globSync, readFileSync } from 'node:fs'
import { posix as path } from 'node:path'
import test from 'node:test'
import ts from 'typescript'

function allowed(file: string, specifier: string) {
  const target = specifier.startsWith('.') ? path.join(path.dirname(file), specifier) : specifier
  if (file.startsWith('node/web-admin/public/')) return target.startsWith('node/web-admin/public/')
  if (target.startsWith('node/web-admin/') || /^node\/application\./.test(target)) return false
  if (file.startsWith('node/core/') && target.startsWith('node/')) return target.startsWith('node/core/')
  if (file === 'node/modules/records/recordWriter.mts' && target.startsWith('node/modules/records/recordReader.')) return false
  if (file === 'node/modules/records/recordReader.mts' && target.startsWith('node/modules/records/recordWriter.')) return false
  if (file.startsWith('node/modules/records/') && target.startsWith('@grpc/')) return false
  if (file.startsWith('node/modules/')) return !/^(node\/infrastructure\/|mysql2(\/|$))/.test(target)
  return true
}

test('search receives its repository through injection and infrastructure cannot import the application', () => {
  const search = 'node/modules/search/search.mts'
  assert.equal(allowed(search, '../../infrastructure/mysql/repository.mts'), false)
  assert.equal(allowed(search, 'mysql2/promise'), false)
  assert.equal(allowed(search, '../catalog/catalog.mts'), true)
  assert.equal(allowed('node/infrastructure/mysql/repository.mts', '../../application.mts'), false)
})

test('record reads and writes share SQL conventions without depending on each other', () => {
  const dir = 'node/modules/records/'
  assert.equal(allowed(dir + 'recordReader.mts', './recordWriter.mts'), false)
  assert.equal(allowed(dir + 'recordWriter.mts', './recordReader.mts'), false)
  assert.equal(allowed(dir + 'recordWriter.mts', './recordSql.mts'), true)
})

test('record operations depend on shared errors and transport adapters', () => {
  const records = 'node/modules/records/recordAttachments.mts'
  assert.equal(allowed(records, '@grpc/grpc-js'), false)
  assert.equal(allowed(records, '../../core/errors.mts'), true)
})

test('core, modules, infrastructure and admin browser code respect dependency boundaries', () => {
  const violations = []
  for (const entry of globSync('node/{core,modules,infrastructure,web-admin/public}/**/*.{js,mjs,cjs,ts,mts,cts}')) {
    const file = entry.replaceAll('\\', '/')
    const { importedFiles } = ts.preProcessFile(readFileSync(file, 'utf8'), true, true)
    for (const { fileName } of importedFiles) {
      if (!allowed(file, fileName)) violations.push(`${file} -> ${fileName}`)
    }
  }
  assert.deepEqual(violations, [])
})

test('application, scripts and fixtures narrow values without unchecked assertions or any', () => {
  const violations: string[] = []
  for (const file of globSync(['{node,scripts,tests}/**/*.{ts,mts,cts}', '*.{ts,mts,cts}'])) {
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest)
    function inspect(node: ts.Node) {
      if (node.kind === ts.SyntaxKind.AnyKeyword || ts.isNonNullExpression(node) ||
          (ts.isPropertyDeclaration(node) && node.exclamationToken) ||
          ((ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) && node.type.getText(source) !== 'const')) {
        const { line } = source.getLineAndCharacterOfPosition(node.getStart(source))
        violations.push(`${file}:${line + 1}`)
      }
      ts.forEachChild(node, inspect)
    }
    inspect(source)
  }
  assert.deepEqual(violations, [])
})
