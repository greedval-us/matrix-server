import { responses } from './responses.ts';
import type { LogEntry, Requests } from './contracts.ts';
import { byId, errorMessage, element, message, numberFormat, timestamp, operations, modules, results } from './presentation.ts';

export function createAccessJournal({ authenticatedRequest, sessionSignal }: Requests,
  selectKey: (id: string, focus: boolean) => void) {
  const journalTitle = byId('journal-title');
  const showAllLogs = byId('show-all-logs', 'button');
  const logFilters = byId('log-filters', 'form');
  const logMethod = byId('log-method', 'select');
  const logFooter = byId('journal-footer');
  const moreLogs = byId('more-logs', 'button');
  const logMessage = byId('log-message');
  const logRows = byId('log-rows', 'tbody');
  const journal = byId('journal');
  let logRequest: AbortController | undefined;
  let selectedId = '';
  let nextLogCursor: string | null = null;

  function select(id: string) {
    selectedId = id;
    showAllLogs.hidden = !selectedId;
    byId('log-key-heading').hidden = Boolean(selectedId);
    journalTitle.textContent = selectedId ? 'Журнал ключа' : 'Журнал запросов';
  }

  function reset() {
    logRequest?.abort();
    logRows.replaceChildren();
    logFilters.reset();
    nextLogCursor = null;
    select('');
  }

  function setFilters(days: string, result: string) {
    byId('log-days', 'select').value = days;
    logMethod.value = '';
    byId('log-result', 'select').value = result === 'all' ? '' : result;
  }

  function renderLog(log: LogEntry) {
    const row = element('tr');
    const code = Number(log.status_code);
    row.append(element('td', timestamp(log.created_at), 'time-cell'));
    if (!selectedId) {
      const id = String(log.access_key_id);
      const cell = element('td');
      const key = element('button', log.label || 'Ключ №' + id, 'log-key');
      key.type = 'button';
      key.addEventListener('click', () => selectKey(id, true));
      cell.append(key, element('span', '№' + id, 'key-id'));
      row.append(cell);
    }
    const method = element('td', operations.get(log.method) || log.method, 'log-method');
    method.append(element('span', modules.get(log.module) || log.module, 'log-module'));
    const outcome = element('td', results.get(code) || 'Неизвестный результат',
      'log-status ' + (code === 0 ? 'ok' : code === 1 ? 'muted' : 'failed'));
    if (code > 1) outcome.append(element('span', 'Код ' + code, 'log-module'));
    row.append(method, outcome, element('td', numberFormat.format(log.duration_ms) + ' мс', 'duration'));
    return row;
  }

  async function loadLogs({ append = false } = {}) {
    const cursor = append ? nextLogCursor : null;
    if (append && (!cursor || moreLogs.disabled)) return;
    logRequest?.abort();
    const controller = new AbortController();
    logRequest = controller;
    if (!append) {
      nextLogCursor = null;
      logRows.replaceChildren();
      journal.scrollTop = 0;
      journal.hidden = true;
      logFooter.hidden = true;
    }
    moreLogs.disabled = true;
    message(logMessage, 'Загружаем журнал…');
    const params = new URLSearchParams({ days: byId('log-days', 'select').value });
    if (logMethod.value) params.set('method', logMethod.value);
    const result = byId('log-result', 'select').value;
    if (result) params.set('result', result);
    if (cursor) params.set('before', cursor);
    const path = selectedId ? '/api/keys/' + encodeURIComponent(selectedId) + '/logs' : '/api/logs';
    try {
      const { logs, nextCursor } = await authenticatedRequest(responses.logs, path + '?' + params, { signal: controller.signal });
      if (controller.signal.aborted || sessionSignal().aborted) return;
      const fragment = document.createDocumentFragment();
      for (const log of logs) fragment.append(renderLog(log));
      const previousCount = logRows.rows.length;
      logRows.append(fragment);
      nextLogCursor = nextCursor;
      const loaded = logRows.rows.length;
      journal.hidden = !loaded;
      logFooter.hidden = !loaded;
      byId('log-count').textContent = 'Показано событий: ' + numberFormat.format(loaded);
      moreLogs.hidden = !nextLogCursor;
      if (append && !nextLogCursor) journal.focus({ preventScroll: true });
      if (append && logs.length) {
        journal.scrollTop = Math.max(0, (logRows.rows[previousCount]?.offsetTop ?? 0) - (journal.querySelector('thead')?.offsetHeight ?? 0));
      }
      message(logMessage, loaded ? '' : 'По выбранным фильтрам событий нет.');
    } catch (error) {
      if (!controller.signal.aborted && !sessionSignal().aborted) message(logMessage, errorMessage(error), true);
    } finally {
      if (logRequest === controller) moreLogs.disabled = false;
    }
  }

  showAllLogs.addEventListener('click', () => selectKey('', true));
  for (const [method, label] of operations) {
    const option = element('option', label);
    option.value = method;
    logMethod.append(option);
  }
  logFilters.addEventListener('submit', (event) => event.preventDefault());
  logFilters.addEventListener('change', () => void loadLogs());
  moreLogs.addEventListener('click', () => void loadLogs({ append: true }));

  return { select, reset, setFilters, refresh: loadLogs, focus: () => journalTitle.focus() };
}
