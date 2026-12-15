import { byId, element, message, numberFormat, setPending, timestamp, operations, modules, results } from './presentation.js';

export function createAccess({ authenticatedRequest, sessionSignal, notice, onOwnersChanged, showAccess }) {
  const refresh = byId('refresh');
  const keyList = byId('key-list');
  const keyMessage = byId('key-message');
  const keySearch = byId('key-search');
  const keyStatusFilter = byId('key-status');
  const journalTitle = byId('journal-title');
  const showAllLogs = byId('show-all-logs');
  const logFilters = byId('log-filters');
  const logMethod = byId('log-method');
  const logFooter = byId('journal-footer');
  const moreLogs = byId('more-logs');
  const logMessage = byId('log-message');
  const logRows = byId('log-rows');
  const journal = byId('journal');
  const issueDialog = byId('issue-dialog');
  const issueForm = byId('issue-form');
  const issuedView = byId('issued-view');
  const issuedKey = byId('issued-key');
  const renameDialog = byId('rename-dialog');
  const renameForm = byId('rename-form');
  const renameLabel = byId('rename-label');
  const revokeDialog = byId('revoke-dialog');
  const revokeForm = byId('revoke-form');
  const revokeButton = byId('open-revoke');
  let keyRequest;
  let logRequest;
  let keys = [];
  let selectedId = '';
  let revokeId = '';
  let renameId = '';
  let nextLogCursor = null;
  function keyStatus(key) {
    if (key.revoked_at) return ['revoked', 'Отозван'];
    if (key.activated_at) return ['active', 'Привязан'];
    return ['pending', 'Ожидает привязки'];
  }

  function selectKey(id, focusJournal = false) {
    if (selectedId !== id) {
      selectedId = id;
      renderKeys();
      renderDetails();
      void loadLogs();
    }
    if (focusJournal) journalTitle.focus();
  }

  function reset() {
    keyRequest?.abort();
    logRequest?.abort();
    keys = [];
    selectedId = '';
    keyList.replaceChildren();
    logRows.replaceChildren();
    logFilters.reset();
    keySearch.value = '';
    keyStatusFilter.value = 'active';
    issuedKey.value = '';
    byId('issued-label').textContent = '';
    renameLabel.value = '';
    for (const id of ['selected-label', 'selected-id', 'selected-status', 'created-at', 'activated-at', 'revoked-at', 'revoke-label']) {
      byId(id).textContent = '';
    }
    if (issueDialog.open) issueDialog.close();
    if (renameDialog.open) renameDialog.close();
    if (revokeDialog.open) revokeDialog.close();
    nextLogCursor = null;
  }

  function start() {
    message(notice);
    message(keyMessage, 'Загружаем ключи…');
    byId('key-count').hidden = true;
    byId('key-breakdown').hidden = true;
    renderDetails();
    refreshDashboard();
  }

  function renderKeys() {
    const focusedId = document.activeElement?.dataset.keyId;
    const fragment = document.createDocumentFragment();
    const query = keySearch.value.trim().replace(/^№\s*/, '').toLocaleLowerCase('ru-RU');
    const filter = keyStatusFilter.value === 'unused' ? 'pending' : keyStatusFilter.value;
    const counts = { active: 0, pending: 0, revoked: 0 };
    let visible = 0;
    let focusedRow;
    for (const key of keys) {
      const [kind, status] = keyStatus(key);
      counts[kind]++;
      if (filter !== 'all' && kind !== filter) continue;
      if (query && !key.id.includes(query) && !key.label.toLocaleLowerCase('ru-RU').includes(query)) continue;
      visible++;
      const row = element('button', undefined, 'key-row');
      row.type = 'button';
      row.dataset.keyId = key.id;
      row.setAttribute('aria-pressed', String(key.id === selectedId));
      row.addEventListener('click', () => selectKey(key.id, matchMedia('(max-width: 850px)').matches));
      const description = element('span');
      description.append(element('span', key.label, 'key-name'), element('span', '№' + key.id, 'key-id'));
      row.append(description, element('span', status, 'pill ' + kind));
      const item = element('li');
      item.append(row);
      fragment.append(item);
      if (key.id === focusedId) focusedRow = row;
    }
    keyList.replaceChildren(fragment);
    focusedRow?.focus({ preventScroll: true });
    const count = byId('key-count');
    count.textContent = visible === keys.length ? visible : visible + ' / ' + keys.length;
    count.hidden = false;
    byId('key-bound').textContent = numberFormat.format(counts.active);
    byId('key-pending').textContent = numberFormat.format(counts.pending);
    byId('key-revoked').textContent = numberFormat.format(counts.revoked);
    byId('key-breakdown').hidden = !keys.length;
    if (!keys.length) message(keyMessage, 'Выпустите первый ключ, чтобы открыть доступ к Matrix.');
    else if (visible) message(keyMessage);
    else if (query) message(keyMessage, 'Ключи не найдены. Измените запрос или статус.');
    else message(keyMessage, 'Ключей с выбранным статусом нет. Выберите другой статус.');
  }

  function renderDetails() {
    const key = keys.find((item) => item.id === selectedId);
    byId('key-detail').hidden = !key;
    showAllLogs.hidden = !selectedId;
    byId('log-key-heading').hidden = Boolean(selectedId);
    journalTitle.textContent = selectedId ? 'Журнал ключа' : 'Журнал запросов';
    if (!key) return;
    byId('selected-label').textContent = key.label;
    byId('selected-id').textContent = 'Ключ №' + key.id;
    const [kind, status] = keyStatus(key);
    const statusNode = byId('selected-status');
    statusNode.className = 'pill ' + kind;
    statusNode.textContent = status;
    byId('created-at').textContent = timestamp(key.created_at);
    byId('activated-at').textContent = timestamp(key.activated_at);
    byId('revoked-at').textContent = timestamp(key.revoked_at);
    byId('revoked-fact').hidden = !key.revoked_at;
    revokeButton.hidden = !!key.revoked_at;
  }

  function renderLog(log) {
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
    const params = new URLSearchParams({ days: byId('log-days').value });
    if (logMethod.value) params.set('method', logMethod.value);
    const result = byId('log-result').value;
    if (result) params.set('result', result);
    if (cursor) params.set('before', cursor);
    const path = selectedId ? '/api/keys/' + encodeURIComponent(selectedId) + '/logs' : '/api/logs';
    try {
      const { logs, nextCursor } = await authenticatedRequest(path + '?' + params, { signal: controller.signal });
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
        journal.scrollTop = Math.max(0, logRows.rows[previousCount].offsetTop - journal.querySelector('thead').offsetHeight);
      }
      message(logMessage, loaded ? '' : 'По выбранным фильтрам событий нет.');
    } catch (error) {
      if (!controller.signal.aborted && !sessionSignal().aborted) message(logMessage, error.message, true);
    } finally {
      if (logRequest === controller) moreLogs.disabled = false;
    }
  }

  async function refreshKeys(preferredId, revealKey) {
    keyRequest?.abort();
    const controller = new AbortController();
    keyRequest = controller;
    refresh.disabled = true;
    try {
      const payload = await authenticatedRequest('/api/keys', { signal: controller.signal });
      if (controller.signal.aborted || sessionSignal().aborted) return;
      keys = payload.keys.map((key) => ({ ...key, id: String(key.id) }));
      const selected = keys.find((key) => key.id === (preferredId || selectedId));
      selectedId = selected?.id ?? '';
      if (revealKey && selected && keyStatusFilter.value !== 'all') {
        const [kind] = keyStatus(selected);
        keyStatusFilter.value = kind === 'pending' ? 'unused' : kind;
      }
      onOwnersChanged(keys);
      renderKeys();
      renderDetails();
    } catch (error) {
      if (!controller.signal.aborted && !sessionSignal().aborted) message(keys.length ? notice : keyMessage, error.message, true);
    } finally {
      if (keyRequest === controller) {
        refresh.disabled = false;
        if (!controller.signal.aborted && !sessionSignal().aborted) void loadLogs();
      }
    }
  }

  function openAnalyticsKey(id, { days, result }) {
    const key = keys.find(row => row.id === String(id));
    if (!key) return;
    keySearch.value = '';
    keyStatusFilter.value = 'all';
    byId('log-days').value = days;
    logMethod.value = '';
    byId('log-result').value = result === 'all' ? '' : result;
    selectedId = key.id;
    showAccess();
    renderKeys();
    renderDetails();
    void loadLogs();
    journalTitle.focus();
  }

  function refreshDashboard(preferredId, { revealKey = false } = {}) {
    void refreshKeys(preferredId, revealKey);
  }

  refresh.addEventListener('click', () => { message(notice); refreshDashboard(); });
  keySearch.addEventListener('input', () => { if (!keyRequest || !refresh.disabled || keys.length) renderKeys(); });
  keyStatusFilter.addEventListener('change', () => { if (!keyRequest || !refresh.disabled || keys.length) renderKeys(); });
  showAllLogs.addEventListener('click', () => selectKey('', true));
  for (const [method, label] of operations) {
    const option = element('option', label);
    option.value = method;
    logMethod.append(option);
  }
  logFilters.addEventListener('submit', (event) => event.preventDefault());
  logFilters.addEventListener('change', () => void loadLogs());
  moreLogs.addEventListener('click', () => void loadLogs({ append: true }));

  byId('open-issue').addEventListener('click', () => {
    message(notice);
    byId('issue-title').textContent = 'Выпустить ключ';
    issueForm.hidden = false;
    issuedView.hidden = true;
    message(byId('issue-error'));
    issueDialog.showModal();
    byId('key-label').focus();
  });

  issueDialog.addEventListener('cancel', (event) => {
    if (issueForm.dataset.pending === 'true') event.preventDefault();
  });
  issueDialog.addEventListener('close', () => {
    issuedKey.value = '';
    byId('issued-label').textContent = '';
    issueForm.reset();
    message(byId('copy-feedback'));
  });
  byId('cancel-issue').addEventListener('click', () => issueDialog.close());
  byId('close-issued').addEventListener('click', () => issueDialog.close());

  issueForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const label = byId('key-label').value.trim();
    if (!label) { message(byId('issue-error'), 'Введите имя ключа.', true); return; }
    const signal = sessionSignal();
    message(byId('issue-error'));
    setPending(issueForm, true);
    try {
      const issued = await authenticatedRequest('/api/keys', { method: 'POST', data: { label } });
      if (signal.aborted) return;
      issuedKey.value = issued.apiKey;
      byId('issued-label').textContent = issued.label;
      byId('issue-title').textContent = 'Ключ №' + issued.id + ' выпущен';
      issueForm.hidden = true;
      issuedView.hidden = false;
      byId('copy-key').focus();
      keySearch.value = '';
      refreshDashboard(String(issued.id), { revealKey: true });
    } catch (error) {
      if (!signal.aborted) message(byId('issue-error'), error.message, true);
    } finally { setPending(issueForm, false); }
  });

  byId('copy-key').addEventListener('click', async () => {
    const feedback = byId('copy-feedback');
    try {
      await navigator.clipboard.writeText(issuedKey.value);
      if (issueDialog.open) message(feedback, 'Ключ скопирован.');
    } catch {
      if (!issueDialog.open) return;
      issuedKey.focus();
      issuedKey.select();
      message(feedback, 'Нажмите Ctrl+C или скопируйте выделенный текст через меню.');
    }
  });

  byId('open-rename').addEventListener('click', () => {
    const key = keys.find((item) => item.id === selectedId);
    if (!key) return;
    renameId = key.id;
    renameLabel.value = key.label;
    message(byId('rename-error'));
    renameDialog.showModal();
    renameLabel.select();
  });
  byId('cancel-rename').addEventListener('click', () => renameDialog.close());
  renameDialog.addEventListener('cancel', (event) => {
    if (renameForm.dataset.pending === 'true') event.preventDefault();
  });
  renameForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const label = renameLabel.value.trim();
    const errorNotice = byId('rename-error');
    if (!label) { message(errorNotice, 'Введите имя ключа.', true); return; }
    const signal = sessionSignal();
    const id = renameId;
    message(errorNotice);
    setPending(renameForm, true);
    try {
      const updated = await authenticatedRequest('/api/keys/' + encodeURIComponent(id) + '/rename', { method: 'POST', data: { label } });
      if (signal.aborted) return;
      const key = keys.find((item) => item.id === id);
      if (key) key.label = updated.label;
      renameDialog.close();
      keySearch.value = '';
      onOwnersChanged(keys);
      renderKeys();
      renderDetails();
      message(notice, 'Имя ключа №' + id + ' изменено.');
      refreshDashboard(id);
    } catch (error) {
      if (!signal.aborted) message(errorNotice, error.message, true);
    } finally { setPending(renameForm, false); }
  });

  revokeButton.addEventListener('click', () => {
    const key = keys.find((item) => item.id === selectedId);
    if (!key || key.revoked_at) return;
    revokeId = key.id;
    byId('revoke-label').textContent = '№' + key.id + ' ' + key.label;
    message(byId('revoke-error'));
    revokeDialog.showModal();
  });
  byId('cancel-revoke').addEventListener('click', () => revokeDialog.close());
  revokeDialog.addEventListener('cancel', (event) => {
    if (revokeForm.dataset.pending === 'true') event.preventDefault();
  });
  revokeForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const id = revokeId;
    const signal = sessionSignal();
    message(byId('revoke-error'));
    setPending(revokeForm, true);
    try {
      const { revoked } = await authenticatedRequest('/api/keys/' + encodeURIComponent(id) + '/revoke', { method: 'POST', data: {} });
      if (signal.aborted) return;
      revokeDialog.close();
      message(notice, revoked ? 'Ключ №' + id + ' отозван.' : 'Ключ №' + id + ' уже был отозван.');
      refreshDashboard(id);
    } catch (error) {
      if (!signal.aborted) message(byId('revoke-error'), error.message, true);
    } finally { setPending(revokeForm, false); }
  });

  return { start, reset, refreshKeys, openAnalyticsKey };
}
