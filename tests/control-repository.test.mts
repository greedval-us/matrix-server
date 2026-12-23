import { present } from './expectValue.mts'
import { codedError, queryAt, type SqlCall } from './sqlFixture.mts'
import type { RecordConnection } from '../node/modules/records/recordDatabase.mts'
type ParametersList = (string | number | null)[]
import test from 'node:test'
import assert from 'node:assert/strict'

const FILE_A = { id: '11111111-1111-4111-8111-111111111111', name: 'акт.pdf', size: '25', mime_type: 'application/pdf' }
const FILE_B = { id: '22222222-2222-4222-8222-222222222222', name: 'scan.txt', size: '0', mime_type: 'text/plain' }
const rawRow = (overrides = {}) => ({ id: '9007199254740993', date: '2026-11-05', number: '+007', fio: 'Иванов И.И.',
  date_of_birth: null, initiator: 'Заявитель', executor: 'Оператор', location: 'Неизвестно',
  note: null, realization: '', intersections: '', files: '[]', ...overrides })

// Only the external MySQL boundary is doubled: SQL, bound parameters and transaction
// ownership are observable outputs of the real repository.
async function repository(responses: unknown[] = [], failures: Partial<Record<'acquire' | 'begin' | 'commit' | 'rollback' | 'release', Error>> = {}) {
  const { ControlRepository } = await import('../node/modules/records/repository.mts')
  const calls: SqlCall[] = []
  async function execute(sql: string, params: ParametersList = [], source = 'pool'): Promise<[unknown, []]> {
    calls.push({ sql, params, source })
    const response = responses.shift()
    if (response instanceof Error) throw response
    return [response ?? [], []]
  }
  const connection: RecordConnection = {
    execute(sql, params) { return execute(sql, params, 'connection') },
    async beginTransaction() { calls.push({ action: 'begin' }); if (failures.begin) throw failures.begin },
    async commit() { calls.push({ action: 'commit' }); if (failures.commit) throw failures.commit },
    async rollback() { calls.push({ action: 'rollback' }); if (failures.rollback) throw failures.rollback },
    destroy() { calls.push({ action: 'destroy' }) },
    release() { calls.push({ action: 'release' }); if (failures.release) throw failures.release },
  }
  const pool = { execute, async getConnection() { calls.push({ action: 'acquire' }); if (failures.acquire) throw failures.acquire; return connection } }
  return { repo: new ControlRepository(pool), calls }
}

test('list returns all explicit display fields and independent attachment metadata without bigint loss', async () => {
  const { repo, calls } = await repository([[rawRow({ source_id: '0007', date_of_birth: 'около 1990 г.',
    group_chat_locality: 'Группа', files: JSON.stringify([FILE_A]) })], [{ total: '9007199254740995' }]])
  const page = await repo.list({})
  assert.deepEqual(page.columns, [
    { key: 'date', label: 'Дата', type: 'date', sortable: true },
    { key: 'id', label: 'ID', type: 'text', sortable: true },
    { key: 'source_id', label: 'Telegram ID', type: 'text', sortable: true },
    { key: 'number', label: 'Номер', type: 'text', sortable: true },
    { key: 'fio', label: 'ФИО', type: 'text', sortable: true },
    { key: 'date_of_birth', label: 'Дата рождения', type: 'text', sortable: true },
    { key: 'group_chat_locality', label: 'Группа, чат, н.п.', type: 'text', sortable: true },
    { key: 'initiator', label: 'Инициатор', type: 'text', sortable: true },
    { key: 'executor', label: 'Исполнитель', type: 'text', sortable: true },
    { key: 'location', label: 'Находится', type: 'text', sortable: true },
    { key: 'note', label: 'Примечание', type: 'text', sortable: true },
    { key: 'realization', label: 'Реализация', type: 'text', sortable: true },
    { key: 'intersections', label: 'Пересечения', type: 'text', sortable: true },
  ])
  assert.deepEqual(page.rows, [{ id: '9007199254740993', values: { date: '2026-11-05', id: '9007199254740993',
    source_id: '0007', number: '+007', fio: 'Иванов И.И.', date_of_birth: 'около 1990 г.',
    group_chat_locality: 'Группа', initiator: 'Заявитель', executor: 'Оператор', location: 'Неизвестно',
    note: '', realization: '', intersections: '' }, files: [FILE_A] }])
  assert.equal(page.total, '9007199254740995')
  assert.match(queryAt(calls, 0).sql, /ORDER BY `date` DESC, `id` DESC LIMIT \? OFFSET \?$/)
  assert.deepEqual(queryAt(calls, 0).params, [100, 0])
})

test('summary pages select the JSON count without fetching attachment metadata', async () => {
  const { files, ...row } = rawRow()
  const { repo, calls } = await repository([[{ ...row, file_count: 2 }], [{ total: '1' }], [{ files: [FILE_A, FILE_B] }]])
  const page = await repo.list({ omit_files: true })
  assert.match(queryAt(calls, 0).sql, /JSON_LENGTH\(`files`\) AS `file_count`/)
  assert.doesNotMatch(queryAt(calls, 0).sql, /, `files`/)
  assert.equal(present(page.rows[0]).file_count, 2)
  assert.deepEqual(present(page.rows[0]).files, [])
  assert.deepEqual(await repo.listFiles(row.id), [FILE_A, FILE_B])
  assert.deepEqual(queryAt(calls, 2).params, [row.id])
  await assert.rejects(repo.listFiles('0'), { code: 3 })
  await assert.rejects(repo.listFiles('3'), { code: 5 })
})

test('literal global search covers every display field before sorting and paging and reuses its filter for count', async () => {
  const query = "50%_=' OR 1=1"
  const { repo, calls } = await repository([[], [{ total: '0' }]])
  await repo.list({ query, sort_key: 'initiator', sort_direction: 'asc', page: 3, page_size: 20 })
  const select = queryAt(calls, 0)
  const count = queryAt(calls, 1)
  assert.ok(!select.sql.includes(query))
  for (const field of ['date', 'id', 'source_id', 'number', 'fio', 'date_of_birth', 'group_chat_locality',
    'initiator', 'executor', 'location', 'note', 'realization', 'intersections']) {
    assert.match(select.sql.slice(select.sql.indexOf(' WHERE ')), new RegExp('`' + field + '`[^?]*LIKE \\?'))
  }
  assert.match(select.sql, /WHERE .* ORDER BY `initiator` ASC, `id` ASC LIMIT \? OFFSET \?$/)
  assert.deepEqual(select.params, [...Array(13).fill("%50=%=_==' OR 1==1%"), 20, 40])
  assert.deepEqual(count.params, Array(13).fill("%50=%=_==' OR 1==1%"))
  assert.equal(present(select.sql.split(' WHERE ')[1]).split(' ORDER BY ')[0], count.sql.split(' WHERE ')[1])
  assert.equal((select.sql.match(/ESCAPE '='/g) ?? []).length, 13)
})

test('column filters refine quick search and use identical conditions for paged rows and count', async () => {
  const { repo, calls } = await repository([[], [{ total: '0' }]])
  const filters = { initiator: '  Отдел_% ', executor: 'Петров', location: 'В РФ', date: '2024-02-29', note: '   ' }
  await repo.list({ query: 'Иванов', filters, sort_key: 'executor', sort_direction: 'asc', page: 2, page_size: 25 })
  const select = queryAt(calls, 0)
  const count = queryAt(calls, 1)
  const where = present(select.sql.split(' WHERE ')[1]).split(' ORDER BY ')[0]
  assert.equal(where, count.sql.split(' WHERE ')[1])
  assert.match(present(where), /^\(.+\) AND COALESCE\(CAST\(`initiator` AS CHAR\), ''\) LIKE \? ESCAPE '=' AND COALESCE\(CAST\(`executor` AS CHAR\), ''\) LIKE \? ESCAPE '=' AND `location` = \? AND `date` = \?$/)
  const expected = [...Array(13).fill('%Иванов%'), '%Отдел=_=%%', '%Петров%', 'В РФ', '2024-02-29']
  assert.deepEqual(count.params, expected)
  assert.deepEqual(select.params, [...expected, 25, 25])
  assert.match(select.sql, /ORDER BY `executor` ASC, `id` ASC LIMIT \? OFFSET \?$/)
})

test('unknown filter keys, malformed filters and unsupported exact values never reach SQL', async () => {
  const { repo, calls } = await repository()
  for (const filters of [null, [], 'test', { files: 'a' }, { 'fio` OR 1=1': 'x' },
    JSON.parse('{"__proto__":"a"}'), { number: 100 }, { date: '2025-02-29' },
    { location: 'РФ' }, { executor: 'x'.repeat(4097) }]) {
    await assert.rejects(repo.list({ filters }), { code: 3 })
  }
  assert.equal(calls.length, 0)
})

test('proto defaults select the first page and ID sort has no contradictory tiebreaker', async () => {
  const { repo, calls } = await repository([[], [{ total: '0' }], [], [{ total: '0' }]])
  await repo.list({ query: '', sort_key: '', sort_direction: '', page: 0, page_size: 0 })
  await repo.list({ sort_key: 'id', sort_direction: 'desc', page: 1, page_size: 1 })
  assert.deepEqual(queryAt(calls, 0).params, [100, 0])
  assert.match(queryAt(calls, 2).sql, /ORDER BY `id` DESC LIMIT \? OFFSET \?$/)
})

test('malformed IDs, sort and page options never reach MySQL', async () => {
  const { repo, calls } = await repository()
  for (const id of ['0', '-1', '01', '18446744073709551616', '1 OR 1=1', 1, '', null]) {
    await assert.rejects(repo.get(id), { code: 3 })
    await assert.rejects(repo.delete(id), { code: 3 })
    await assert.rejects(repo.update(id, { note: 'x' }), { code: 3 })
  }
  for (const request of [null, [], { sort_key: 'files' }, { sort_key: 'id DESC;--' }, { sort_key: '__proto__' },
    { sort_direction: 'drop' }, { page: -1 }, { page: 1.5 }, { page: '1' }, { page_size: 1001 },
    { page_size: -1 }, { query: 9 }, { query: 'x'.repeat(4097) }]) {
    await assert.rejects(repo.list(request), { code: 3 })
  }
  assert.equal(calls.length, 0)
})

test('a stale edit rolls back without writing any of its fields', async () => {
  const { repo, calls } = await repository([[rawRow({ note: 'new' })]])
  await assert.rejects(repo.update('9007199254740993', { note: 'replacement', executor: '' },
    { note: 'old', executor: 'Оператор' }), { code: 10 })
  assert.equal(calls.some(call => call.sql?.startsWith('UPDATE')), false)
  assert.ok(calls.some(call => call.action === 'rollback'))
})

test('a concurrent change to an untouched column survives the locked update', async () => {
  const current = rawRow({ executor: 'other', note: null })
  const { repo, calls } = await repository([[current], { affectedRows: 1 }, [{ ...current, note: 'new' }]])
  const result = await repo.update(current.id, { note: 'new' }, { note: '' })
  assert.equal(result.values.executor, 'other')
  assert.equal(result.values.note, 'new')
  const queries = calls.filter(call => call.sql !== undefined)
  assert.match(present(queries[0]).sql, /FOR UPDATE$/)
  assert.ok(queries.every(call => call.source === 'connection'))
  assert.deepEqual(present(queries[1]).params, ['new', current.id])
  assert.ok(calls.some(call => call.action === 'commit'))
})

test('incomplete edit preconditions are rejected before SQL', async () => {
  const { repo, calls } = await repository()
  await assert.rejects(repo.update('1', { note: 'new', fio: '' }, { note: '' }), { code: 3 })
  assert.equal(calls.length, 0)
})

test('row CRUD binds text and preserves unsigned bigint generated IDs', async () => {
  const note = "Robert'); DROP TABLE control;--"
  const { repo, calls } = await repository([{ insertId: '-1' }, [rawRow({ id: '18446744073709551615', note })],
    { affectedRows: 0 }, [rawRow({ id: '18446744073709551615', note })]])
  const created = await repo.create({ number: '+007', note })
  assert.equal(created.id, '18446744073709551615')
  assert.ok(!queryAt(calls, 0).sql.includes(note))
  assert.deepEqual(queryAt(calls, 0).params, ['+007', note])
  assert.deepEqual(queryAt(calls, 1).params, ['18446744073709551615'])
  assert.equal((await repo.update('18446744073709551615', { note })).values.note, note)
  assert.deepEqual(queryAt(calls, 2).params, [note, '18446744073709551615'])
})

test('initiator is optional, roundtrips as plain text and can be cleared without changing executor', async () => {
  const initiator = "Заявитель'); DROP TABLE control;--"
  const { repo, calls } = await repository([{ insertId: '1' }, [rawRow({ id: '1', initiator })],
    { affectedRows: 1 }, [rawRow({ id: '1', initiator: '' })], [rawRow({ id: '2', initiator: null })]])
  const created = await repo.create({ initiator, executor: 'Оператор' })
  assert.equal(created.values.initiator, initiator)
  assert.equal(created.values.executor, 'Оператор')
  assert.equal(queryAt(calls, 0).sql, 'INSERT INTO `control` (`initiator`, `executor`) VALUES (?, ?)')
  assert.deepEqual(queryAt(calls, 0).params, [initiator, 'Оператор'])
  assert.match(queryAt(calls, 1).sql, /`date_of_birth`, `group_chat_locality`, `initiator`, `executor`/)
  const cleared = await repo.update('1', { initiator: '' })
  assert.equal(cleared.values.initiator, '')
  assert.equal(cleared.values.executor, 'Оператор')
  assert.equal(queryAt(calls, 2).sql, 'UPDATE `control` SET `initiator` = ? WHERE `id` = ?')
  assert.deepEqual(queryAt(calls, 2).params, ['', '1'])
  assert.equal((await repo.get('2')).values.initiator, '')
})

test('Telegram ID, plain-text birth date and locality are writable without changing record IDs or files', async () => {
  const fields = { source_id: '0007', date_of_birth: 'около 1990 г.', group_chat_locality: 'Группа' }
  const id = '9007199254740993'
  const { repo, calls } = await repository([{ affectedRows: 1 }, [rawRow({ ...fields, files: [FILE_A] })]])
  const saved = await repo.update(id, fields)
  assert.equal(saved.id, id)
  assert.deepEqual(saved.files, [FILE_A])
  for (const [key, value] of Object.entries(fields)) assert.equal(saved.values[key], value)
  assert.match(queryAt(calls, 0).sql, /^UPDATE `control` SET `source_id` = \?, `date_of_birth` = \?, `group_chat_locality` = \? WHERE `id` = \?$/)
  assert.deepEqual(queryAt(calls, 0).params, [...Object.values(fields), id])
})

test('empty create relies on database date defaults while a blank record date binds NULL', async () => {
  const { repo, calls } = await repository([{ insertId: '1' }, [rawRow({ id: '1' })],
    { insertId: '2' }, [rawRow({ id: '2', date: null })]])
  assert.equal((await repo.create({})).values.location, 'Неизвестно')
  assert.match(queryAt(calls, 0).sql, /^INSERT INTO `control` \(\) VALUES \(\)$/)
  assert.deepEqual(queryAt(calls, 0).params, [])
  await repo.create({ date: '', date_of_birth: '' })
  assert.deepEqual(queryAt(calls, 2).params, [null, ''])
})

test('valid location values are written and returned by the control CRUD', async () => {
  const { repo, calls } = await repository([
    { insertId: '1' }, [rawRow({ id: '1', location: 'В РФ' })],
    { affectedRows: 1 }, [rawRow({ id: '1', location: 'Выехал из РФ' })],
    { affectedRows: 1 }, [rawRow({ id: '1' })],
  ])
  assert.equal((await repo.create({ location: 'В РФ' })).values.location, 'В РФ')
  assert.equal((await repo.update('1', { location: 'Выехал из РФ' })).values.location, 'Выехал из РФ')
  assert.equal((await repo.update('1', { location: 'Неизвестно' })).values.location, 'Неизвестно')
  assert.deepEqual(queryAt(calls, 0).params, ['В РФ'])
  assert.deepEqual(queryAt(calls, 2).params, ['Выехал из РФ', '1'])
  assert.deepEqual(queryAt(calls, 4).params, ['Неизвестно', '1'])
})

test('writes reject immutable fields, nonstrings, impossible calendar dates and byte or character overflow', async () => {
  const { repo, calls } = await repository()
  const invalid = [{ id: '1' }, { files: '[]' }, { unknown: '' }, { note: null }, { number: 'x'.repeat(65) },
    { fio: '😀'.repeat(256) }, { initiator: '😀'.repeat(256) }, { initiator: null }, { executor: 'я'.repeat(256) }, { note: 'я'.repeat(32768) },
    { realization: 'x'.repeat(65536) }, { intersections: '😀'.repeat(16384) },
    { birth_date_text: '' }, { date_of_birth: 'я'.repeat(32768) }, { location: '' }, { location: 'в рф' }, { location: 'В РФ ' },
    ...['2025-02-29', '2024-04-31', '0999-01-01', '2024-2-03', '0000-00-00', '2024-01-01T00:00:00Z'].map(date => ({ date }))]
  for (const values of invalid) {
    await assert.rejects(repo.create(values), { code: 3 })
    await assert.rejects(repo.update('1', values), { code: 3 })
  }
  await assert.rejects(repo.update('1', {}), { code: 3 })
  assert.equal(calls.length, 0)
})

test('valid leap dates, astral varchar boundaries and maximum TEXT bytes are accepted', async () => {
  const { repo, calls } = await repository([{ insertId: '3' }, [rawRow({ id: '3' })]])
  await repo.create({ date: '2000-02-29', date_of_birth: '😀'.repeat(16383) + 'abc', number: '😀'.repeat(64),
    fio: '😀'.repeat(255), initiator: '😀'.repeat(255), executor: 'я'.repeat(255), note: 'x'.repeat(65535) })
  assert.equal(queryAt(calls, 0).params[0], '2000-02-29')
  const note = queryAt(calls, 0).params[1]
  assert.ok(typeof note === 'string')
  assert.equal(Buffer.byteLength(note, 'utf8'), 65535)
  assert.equal(queryAt(calls, 0).params[3], '😀'.repeat(255))
  assert.equal(queryAt(calls, 0).params[4], '😀'.repeat(255))
})

test('get and update report absent rows and SQL errors never expose SQL or credentials', async () => {
  const duplicate = Object.assign(new Error('secret duplicate query'), { code: 'ER_DUP_ENTRY' })
  const { repo } = await repository([[], { affectedRows: 0 }, [], duplicate, new Error('secret password query')])
  await assert.rejects(repo.get('1'), { code: 5 })
  await assert.rejects(repo.update('1', { note: 'x' }), { code: 5 })
  await assert.rejects(repo.create({ fio: 'x' }), error => codedError(error) && error.code === 6 && !error.message.includes('secret'))
  await assert.rejects(repo.get('1'), error => codedError(error) && error.code === 14 && !error.message.includes('secret'))
})

test('adding attachments locks metadata then atomically appends and commits before releasing', async () => {
  const { repo, calls } = await repository([[{ files: JSON.stringify([FILE_A]) }], { affectedRows: 1 }])
  assert.deepEqual(await repo.addFiles('1', [FILE_B]), [FILE_B])
  assert.deepEqual(calls.filter(call => call.action).map(call => call.action), ['acquire', 'begin', 'commit', 'release'])
  const queries = calls.filter(call => call.sql !== undefined)
  assert.match(present(queries[0]).sql, /^SELECT `files` FROM `control` WHERE `id` = \? FOR UPDATE$/)
  assert.equal(present(queries[0]).source, 'connection')
  assert.deepEqual(present(queries[0]).params, ['1'])
  assert.match(present(queries[1]).sql, /^UPDATE `control` SET `files` = \? WHERE `id` = \?$/)
  assert.deepEqual(present(queries[1]).params, [JSON.stringify([FILE_A, FILE_B]), '1'])
  assert.equal(present(queries[1]).source, 'connection')
})

test('attachment input validates IDs, filenames, types and bounded sizes before acquiring a transaction', async () => {
  const { repo, calls } = await repository()
  for (const files of [[], null, [{ ...FILE_A, id: '../secret' }], [{ ...FILE_A, name: '../secret' }],
    [{ ...FILE_A, name: 'C:\\secret' }], [{ ...FILE_A, name: 'x\u0000.pdf' }], [{ ...FILE_A, name: 'x\u0085.pdf' }], [{ ...FILE_A, name: 'x'.repeat(256) }],
    [{ ...FILE_A, size: '26214401' }], [{ ...FILE_A, size: 1 }], [{ ...FILE_A, size: '-1' }],
    [{ ...FILE_A, mime_type: 'text/plain\r\nx: injected' }], [{ ...FILE_A, path: '/private' }], [FILE_A, FILE_A]]) {
    await assert.rejects(repo.addFiles('1', files), { code: 3 })
  }
  await assert.rejects(repo.getFile('1', '../secret'), { code: 3 })
  await assert.rejects(repo.removeFile('1', 'bad-id'), { code: 3 })
  assert.equal(calls.length, 0)
})

test('duplicate stored UUID, missing row, and metadata write failure roll back and release', async () => {
  const { repo, calls } = await repository([[{ files: [FILE_A] }], [], [{ files: [] }], new Error('secret write failure')])
  await assert.rejects(repo.addFiles('1', [FILE_A]), { code: 6 })
  await assert.rejects(repo.addFiles('2', [FILE_B]), { code: 5 })
  await assert.rejects(repo.addFiles('3', [FILE_B]), error => codedError(error) && error.code === 14 && !error.message.includes('secret'))
  assert.equal(calls.filter(call => call.action === 'rollback').length, 3)
  assert.equal(calls.filter(call => call.action === 'release').length, 3)
  assert.equal(calls.filter(call => call.action === 'commit').length, 0)
})

test('the per-row metadata limit refuses append without replacing existing attachments', async () => {
  const files = Array.from({ length: 1000 }, (_, index) => ({ ...FILE_A, id: `11111111-1111-4111-8111-${String(index).padStart(12, '0')}` }))
  const { repo, calls } = await repository([[{ files }]])
  await assert.rejects(repo.addFiles('1', [FILE_B]), error => codedError(error) && error.code === 8 && error.metadataRolledBack === true)
  assert.equal(calls.filter(call => call.sql?.startsWith('UPDATE')).length, 0)
  assert.ok(calls.some(call => call.action === 'rollback'))
})

test('failed metadata UPDATE permits staged-content cleanup only after confirmed rollback', async () => {
  const { repo, calls } = await repository([[{ files: [] }], new Error('secret failed UPDATE')])
  await assert.rejects(repo.addFiles('1', [FILE_B]), error => codedError(error) && error.code === 14
    && error.metadataRolledBack === true && !error.message.includes('secret'))
  assert.deepEqual(calls.filter(call => call.action).map(call => call.action), ['acquire', 'begin', 'rollback', 'release'])
})

test('lost COMMIT response remains uncertain even when a subsequent rollback succeeds', async () => {
  const { repo, calls } = await repository([[{ files: [] }], { affectedRows: 1 }], { commit: new Error('secret lost COMMIT response') })
  await assert.rejects(repo.addFiles('1', [FILE_B]), error => codedError(error) && error.code === 14
    && !Object.hasOwn(error, 'metadataRolledBack') && !error.message.includes('secret'))
  assert.deepEqual(calls.filter(call => call.action).map(call => call.action), ['acquire', 'begin', 'commit', 'rollback', 'release'])
})

test('failed rollback never certifies metadata cleanup and destroys the dirty connection', async () => {
  const { repo, calls } = await repository([[{ files: [] }], new Error('secret failed UPDATE')], { rollback: new Error('secret failed rollback') })
  await assert.rejects(repo.addFiles('1', [FILE_B]), error => codedError(error) && error.code === 14
    && !Object.hasOwn(error, 'metadataRolledBack') && !error.message.includes('secret'))
  assert.deepEqual(calls.filter(call => call.action).map(call => call.action), ['acquire', 'begin', 'rollback', 'destroy'])
})

test('dependency failures before metadata operations certify that no metadata could have been published', async () => {
  for (const phase of ['acquire', 'begin']) {
    const { repo, calls } = await repository([], { [phase]: new Error(`secret ${phase} failure`) })
    await assert.rejects(repo.addFiles('1', [FILE_B]), error => codedError(error) && error.code === 14
      && error.metadataRolledBack === true && !error.message.includes('secret'))
    assert.ok(!calls.some(call => call.sql))
    assert.ok(!calls.some(call => call.action === 'commit'))
  }
})

test('file lookups require ownership by the requested row and validate stored metadata', async () => {
  const { repo, calls } = await repository([[{ files: JSON.stringify([FILE_A]) }], [{ files: [] }], [],
    [{ files: JSON.stringify([{ ...FILE_A, name: '../private' }]) }], [{ files: 'not-json' }]])
  assert.deepEqual(await repo.getFile('1', FILE_A.id), FILE_A)
  assert.deepEqual(queryAt(calls, 0).params, ['1'])
  await assert.rejects(repo.getFile('2', FILE_A.id), { code: 5 })
  await assert.rejects(repo.getFile('3', FILE_A.id), { code: 5 })
  await assert.rejects(repo.getFile('4', FILE_A.id), { code: 13 })
  await assert.rejects(repo.getFile('5', FILE_A.id), { code: 13 })
})

test('an unexpected result set instead of write confirmation rolls back file metadata', async () => {
  const { repo, calls } = await repository([[{ files: [] }], []])
  await assert.rejects(repo.addFiles('1', [FILE_A]), { code: 14, metadataRolledBack: true })
  assert.equal(calls.some(call => call.action === 'commit'), false)
})

test('a release error cannot mask a confirmed write or a rolled-back failure', async () => {
  const { repo, calls } = await repository([[{ files: [] }], { affectedRows: 1 }, [{ files: [] }], new Error('write failed')],
    { release: new Error('connection unusable') })
  assert.deepEqual(await repo.addFiles('1', [FILE_A]), [FILE_A])
  await assert.rejects(repo.addFiles('2', [FILE_B]), { code: 14, metadataRolledBack: true })
  assert.equal(calls.filter(call => call.action === 'destroy').length, 2)
})

test('removal locks current metadata and returns the removed file after commit', async () => {
  const { repo, calls } = await repository([[{ files: [FILE_A, FILE_B] }], { affectedRows: 1 }, [{ files: [FILE_B] }]])
  assert.deepEqual(await repo.removeFile('1', FILE_A.id), FILE_A)
  const update = calls.find(call => call.sql?.startsWith('UPDATE'))
  assert.deepEqual(present(update).params, [JSON.stringify([FILE_B]), '1'])
  assert.ok(calls.some(call => call.sql?.endsWith('FOR UPDATE')))
  assert.ok(calls.some(call => call.action === 'commit'))
  await assert.rejects(repo.removeFile('1', FILE_A.id), { code: 5 })
  assert.equal(calls.filter(call => call.action === 'release').length, 2)
})

test('deleting a row locks attachments and refuses attached rows without issuing DELETE', async () => {
  const { repo, calls } = await repository([[{ files: [FILE_A] }], [{ files: [] }], { affectedRows: 1 }, []])
  await assert.rejects(repo.delete('1'), { code: 9 })
  assert.equal(calls.filter(call => call.sql?.startsWith('DELETE')).length, 0)
  assert.deepEqual(await repo.delete('2'), { deleted: true })
  await assert.rejects(repo.delete('3'), { code: 5 })
  assert.ok(calls.filter(call => call.sql?.startsWith('SELECT')).every(call => call.sql?.endsWith('FOR UPDATE')))
  assert.equal(calls.filter(call => call.action === 'rollback').length, 2)
  assert.equal(calls.filter(call => call.action === 'commit').length, 1)
  assert.equal(calls.filter(call => call.action === 'release').length, 3)
})

test('malformed database rows fail at the database boundary before any metadata is published', async () => {
  for (const result of [{ affectedRows: 1 }, [null], ['private driver detail'], [[]]]) {
    const { repo } = await repository([result])
    await assert.rejects(repo.get('1'), { code: 14, message: 'Operational database is unavailable' })
  }
  const { repo } = await repository([[rawRow()], { total: 1 }])
  await assert.rejects(repo.list({}), { code: 14, message: 'Operational database is unavailable' })
})
