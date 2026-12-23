import type { ExportMetrics, Snapshot } from './contracts.ts';

export function analyticsCsv(snapshot: Snapshot) {
  const { stats: { totals, topKeys, usage }, filters } = snapshot;
  const exportRows: unknown[][] = [
    ['Раздел', 'Наименование', 'Период (дни, UTC)', 'Владелец', 'Результат',
      'Запросы', 'Операции', 'Служебные проверки', 'Успешно', 'Ошибки', 'Отмены',
      'Среднее, мс', 'p95 успешных, мс', 'Последний запрос (UTC)', 'Ключи', 'Привязано', 'Активные владельцы',
      'Ожидают привязки', 'Отозвано', 'Поиски', 'С совпадениями', 'Без совпадений',
      'Итог поиска неизвестен', 'Поиски с известными полями'],
  ];
  const add = (section: string, name: string, data: ExportMetrics) => exportRows.push([
    section, name, filters.days, filters.owner || '', filters.result || 'all', data.requests,
    data.actions, data.checks, data.successes, data.errors, data.cancelled, data.averageMs,
    data.p95SuccessMs, data.lastActivity, data.keys?.total, data.keys?.bound, data.activeOwners,
    data.keys?.pending, data.keys?.revoked,
    data.search?.requests, data.search?.withMatches, data.search?.withoutMatches,
    data.search?.unknown, data.search?.knownFields,
  ]);
  add('Итого', '', { ...totals, ...usage });
  for (const owner of usage.owners) add('Владелец', owner.label, owner);
  if (usage.search) {
    const { averageMs, p95SuccessMs, fields } = usage.search;
    add('Поиск', '', { averageMs, p95SuccessMs, search: usage.search });
    for (const { field, requests } of fields) add('Поле поиска', field, { requests });
  }
  for (const operation of usage.operations) {
    add(operation.background ? 'Проверка' : 'Операция', operation.module + '/' + operation.method, operation);
  }
  for (const day of usage.daily) add('День', day.day, day);
  for (const { code, requests } of usage.errorCodes) add('Код ошибки', String(code), { errors: requests });
  for (const key of topKeys) add('Ключ', key.label + ' №' + key.id, key);
  const cell = (value: unknown) => {
    const text = String(value ?? '');
    const escaped = typeof value === 'string' && /^[\s\uFEFF]*[=+@-]/u.test(text) ? "'" + text : text;
    return '"' + escaped.replaceAll('"', '""') + '"';
  };
  return '\uFEFF' + exportRows.map(row => row.map(cell).join(';')).join('\r\n') + '\r\n';
}
