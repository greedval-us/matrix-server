import type { Analytics, SearchMetrics } from './contracts.ts';
import { byId, element, timestamp, numberFormat, operations, modules, results } from './presentation.ts';

const dayFormat = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const percentFormat = new Intl.NumberFormat('ru-RU', { style: 'percent', maximumFractionDigits: 1 });
const searchFieldNames = new Map(Object.entries({
  number: 'Телефон', mail: 'Электронная почта', snils: 'СНИЛС', inn: 'ИНН', passport: 'Паспорт',
  fio: 'ФИО', date_of_birth: 'Дата рождения', telegram: 'Telegram', vk: 'ВКонтакте',
  facebook: 'Facebook', imsi: 'IMSI', imei: 'IMEI', grz: 'Госномер', vin: 'VIN',
}));

interface ViewOptions {
  analyticsOwner: HTMLSelectElement;
  analyticsResult: HTMLSelectElement;
  analyticsSort: HTMLSelectElement;
  refreshAnalytics(): Promise<void>;
  openAnalyticsKey(id: string): void;
}

export function createAnalyticsView({
  analyticsOwner, analyticsResult, analyticsSort, refreshAnalytics, openAnalyticsKey,
}: ViewOptions) {
  function renderAnalyticsOperations(rows: Analytics['usage']['operations']) {
    const sort = analyticsSort.value === 'errors' || analyticsSort.value === 'p95SuccessMs' ? analyticsSort.value : 'requests';
    const sorted = [...rows].sort((a, b) =>
      (b[sort] ?? -1) - (a[sort] ?? -1) || b.requests - a.requests);
    byId('analytics-operation-rows').replaceChildren(...sorted.map(row => {
      const tr = element('tr');
      const name = element('th');
      name.scope = 'row';
      const title = operations.get(row.method) || row.method;
      name.append(element('strong', title), element('span',
        row.background ? 'Служебная проверка' : (modules.get(row.module) || row.module), 'analytics-meta'));
      const errors = element('td', numberFormat.format(row.errors));
      if (analyticsResult.value === 'all' && row.errors && row.requests) {
        errors.append(element('span', percentFormat.format(row.errors / row.requests), 'analytics-meta'));
      }
      tr.append(name,
        element('td', numberFormat.format(row.requests)),
        element('td', numberFormat.format(row.successes)),
        errors,
        element('td', numberFormat.format(row.cancelled)),
        element('td', row.p95SuccessMs == null ? '—' : numberFormat.format(row.p95SuccessMs) + ' мс'));
      return tr;
    }));
    byId('analytics-operations-table').hidden = !rows.length;
    byId('analytics-operations-empty').hidden = Boolean(rows.length);
  }

  function renderSearchAnalytics(search?: SearchMetrics) {
    byId('analytics-search-panel').hidden = !search;
    if (!search) return;
    const { requests, withMatches, withoutMatches, unknown, averageMs, p95SuccessMs, knownFields, fields } = search;
    byId('analytics-search-owner').textContent = analyticsOwner.value || 'Все владельцы';
    byId('analytics-search-empty').hidden = requests > 0;
    byId('analytics-search-content').hidden = requests === 0;
    byId('search-metric-requests').textContent = numberFormat.format(requests);
    const knownOutcomes = withMatches + withoutMatches;
    byId('search-metric-empty').textContent = knownOutcomes ? numberFormat.format(withoutMatches) : '—';
    byId('search-metric-outcomes').textContent = unknown
      ? `Итог известен для ${numberFormat.format(knownOutcomes)} из ${numberFormat.format(requests)}`
      : '';
    const duration = (value: number | null) => value == null ? '—'
      : value >= 1000 ? numberFormat.format(value / 1000) + ' с' : numberFormat.format(value) + ' мс';
    byId('search-metric-average').textContent = duration(averageMs);
    byId('search-metric-p95').textContent = duration(p95SuccessMs);
    byId('analytics-search-coverage').textContent = knownFields
      ? `Поля известны для ${numberFormat.format(knownFields)} из ${numberFormat.format(requests)} запросов. В одном запросе может быть несколько полей.`
      : 'За выбранный период нет запросов с сохранёнными именами полей.';
    byId('analytics-search-fields').hidden = !fields.length;
    byId('analytics-search-field-rows').replaceChildren(...fields.map(({ field, requests }) => {
      const row = element('tr');
      const name = element('th', searchFieldNames.get(field) || field);
      name.scope = 'row';
      const count = element('td');
      const barAndCount = element('div', undefined, 'daily-total');
      const bar = element('meter');
      bar.max = Math.max(knownFields, 1);
      bar.value = requests;
      bar.setAttribute('aria-hidden', 'true');
      barAndCount.append(bar, element('span', numberFormat.format(requests)));
      count.append(barAndCount);
      row.append(name, count, element('td', knownFields ? percentFormat.format(requests / knownFields) : '—'));
      return row;
    }));
  }

  function renderAnalytics({ totals, topKeys, usage }: Analytics) {
    byId('metric-actions').textContent = numberFormat.format(usage.actions);
    byId('metric-checks').textContent = 'Служебных проверок: ' + numberFormat.format(usage.checks);
    byId('metric-active').textContent = numberFormat.format(usage.activeOwners);
    byId('metric-errors').textContent = numberFormat.format(totals.errors);
    byId('metric-cancelled').textContent = numberFormat.format(usage.cancelled);

    renderOwners(usage);
    renderSearchAnalytics(usage.search);
    renderAnalyticsOperations(usage.operations);
    renderDaily(usage.daily);
    renderErrors(usage.errorCodes);
    renderTopKeys(topKeys);
  }

  function renderOwners(usage: Analytics['usage']) {
    const owners = usage.owners;
    byId('analytics-owners-table').hidden = !owners.length;
    byId('analytics-owners-empty').hidden = Boolean(owners.length);
    byId('analytics-owner-count').textContent = analyticsOwner.value
      ? 'Выбранный владелец'
      : `Показано ${numberFormat.format(owners.length)} из ${numberFormat.format(usage.ownerCount ?? owners.length)}`;
    byId('analytics-owner-rows').replaceChildren(...owners.map(owner => {
      const row = element('tr');
      const name = element('th');
      name.scope = 'row';
      if (analyticsOwner.value === owner.label) name.append(element('strong', owner.label));
      else {
        const button = element('button', owner.label, 'log-key');
        button.type = 'button';
        button.addEventListener('click', () => {
          if (![...analyticsOwner.options].some(option => option.value === owner.label)) return;
          analyticsOwner.value = owner.label;
          analyticsOwner.focus();
          void refreshAnalytics();
        });
        name.append(button);
      }
      const keyCount = element('td', numberFormat.format(owner.keys.total));
      keyCount.append(element('span', numberFormat.format(owner.keys.bound) + ' привязано', 'analytics-meta'));
      const activity = element('td', numberFormat.format(owner.actions));
      activity.append(element('span', numberFormat.format(owner.checks) + ' проверок', 'analytics-meta'));
      const search = element('td', owner.search ? numberFormat.format(owner.search.requests) : '—');
      if (owner.search && (owner.search.withMatches || owner.search.withoutMatches)) {
        search.append(element('span', numberFormat.format(owner.search.withoutMatches) + ' без совпадений', 'analytics-meta'));
      }
      row.append(name, keyCount, activity, search, element('td', numberFormat.format(owner.errors)),
        element('td', numberFormat.format(owner.cancelled)), element('td', timestamp(owner.lastActivity), 'time-cell'));
      return row;
    }));
  }

  function renderDaily(daily: Analytics['usage']['daily']) {
    const maximum = Math.max(1, ...daily.map(({ actions }) => actions));
    const days = document.createDocumentFragment();
    for (const { day, actions, checks, errors } of [...daily].reverse()) {
      const row = element('tr');
      const date = new Date(day + 'T00:00:00Z');
      const time = element('time', dayFormat.format(date));
      time.dateTime = day;
      const dateCell = element('td');
      dateCell.append(time);
      const totalCell = element('td');
      const barAndCount = element('div', undefined, 'daily-total');
      const bar = element('meter');
      bar.max = maximum;
      bar.value = actions;
      bar.setAttribute('aria-hidden', 'true');
      barAndCount.append(bar, element('span', numberFormat.format(actions)));
      totalCell.append(barAndCount);
      row.append(dateCell, totalCell, element('td', numberFormat.format(checks)), element('td', numberFormat.format(errors)));
      days.append(row);
    }
    byId('daily-rows').replaceChildren(days);
  }

  function renderErrors(errorCodes: Analytics['usage']['errorCodes']) {
    byId('analytics-errors-empty').hidden = Boolean(errorCodes.length);
    byId('analytics-error-codes').replaceChildren(...errorCodes.map(({ code, requests }) => {
      const row = element('div');
      row.append(element('dt', (results.get(code) || 'Ошибка') + ' (' + code + ')'),
        element('dd', numberFormat.format(requests)));
      return row;
    }));
  }

  function renderTopKeys(topKeys: Analytics['topKeys']) {
    const top = document.createDocumentFragment();
    for (const { id, label, requests, errors } of topKeys) {
      const item = element('li');
      const button = element('button', undefined, 'top-key');
      button.type = 'button';
      button.addEventListener('click', () => openAnalyticsKey(id));
      const name = element('span', undefined, 'top-key-name');
      name.append(element('span', label), element('span', '№' + id, 'key-id'));
      const metrics = element('span', undefined, 'top-key-metrics');
      metrics.append(
        element('span', numberFormat.format(requests) + ' запр.'),
        element('span', numberFormat.format(errors) + ' ош.', 'log-module'),
      );
      button.append(name, metrics);
      item.append(button);
      top.append(item);
    }
    byId('top-keys-empty').hidden = Boolean(topKeys.length);
    byId('top-keys').replaceChildren(top);
  }

  return { renderAnalytics, renderAnalyticsOperations };
}
