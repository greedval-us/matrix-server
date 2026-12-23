import { responses } from './responses.ts';
import type { AccessKey, Requests } from './contracts.ts';
import { byId, errorMessage, element, message, numberFormat, timestamp } from './presentation.ts';
import { createAccessDialogs } from './accessDialogs.ts';
import { createAccessJournal } from './accessJournal.ts';

interface AccessOptions extends Requests {
  notice: HTMLElement;
  onOwnersChanged(keys: AccessKey[]): void;
  showAccess(): void;
}

export function createAccess({ authenticatedRequest, sessionSignal, notice, onOwnersChanged, showAccess }: AccessOptions) {
  const refresh = byId('refresh', 'button');
  const keyList = byId('key-list');
  const keyMessage = byId('key-message');
  const keySearch = byId('key-search', 'input');
  const keyStatusFilter = byId('key-status', 'select');
  let keyRequest: AbortController | undefined;
  let keys: AccessKey[] = [];
  let selectedId = '';
  const selectedKey = () => keys.find(item => item.id === selectedId);
  const journal = createAccessJournal({ authenticatedRequest, sessionSignal }, selectKey);
  const dialogs = createAccessDialogs({
    authenticatedRequest, sessionSignal, notice, selectedKey,
    issued(id) {
      keySearch.value = '';
      void refreshKeys(id, true);
    },
    renamed(id, label) {
      const key = keys.find(item => item.id === id);
      if (key) key.label = label;
      keySearch.value = '';
      onOwnersChanged(keys);
      renderKeys();
      renderDetails();
      void refreshKeys(id);
    },
    revoked(id) { void refreshKeys(id); },
  });

  function keyStatus(key: AccessKey): ['pending' | 'active' | 'revoked', string] {
    if (key.revoked_at) return ['revoked', 'Отозван'];
    if (key.activated_at) return ['active', 'Привязан'];
    return ['pending', 'Ожидает привязки'];
  }

  function selectKey(id: string, focusJournal = false) {
    if (selectedId !== id) {
      selectedId = id;
      renderKeys();
      renderDetails();
      void journal.refresh();
    }
    if (focusJournal) journal.focus();
  }

  function reset() {
    keyRequest?.abort();
    journal.reset();
    dialogs.reset();
    keys = [];
    selectedId = '';
    keyList.replaceChildren();
    keySearch.value = '';
    keyStatusFilter.value = 'active';
    for (const id of ['selected-label', 'selected-id', 'selected-status', 'created-at', 'activated-at', 'revoked-at']) {
      byId(id).textContent = '';
    }
  }

  function start() {
    message(notice);
    message(keyMessage, 'Загружаем ключи…');
    byId('key-count').hidden = true;
    byId('key-breakdown').hidden = true;
    renderDetails();
    void refreshKeys();
  }

  function renderKeys() {
    const focusedId = document.activeElement?.getAttribute('data-key-id');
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
    count.textContent = visible === keys.length ? String(visible) : visible + ' / ' + keys.length;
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
    const key = selectedKey();
    byId('key-detail').hidden = !key;
    journal.select(selectedId);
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
    dialogs.revokeButton.hidden = !!key.revoked_at;
  }

  async function refreshKeys(preferredId?: string, revealKey = false) {
    keyRequest?.abort();
    const controller = new AbortController();
    keyRequest = controller;
    refresh.disabled = true;
    try {
      const payload = await authenticatedRequest(responses.keys, '/api/keys', { signal: controller.signal });
      if (controller.signal.aborted || sessionSignal().aborted) return;
      keys = payload.keys;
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
      if (!controller.signal.aborted && !sessionSignal().aborted) message(keys.length ? notice : keyMessage, errorMessage(error), true);
    } finally {
      if (keyRequest === controller) {
        refresh.disabled = false;
        if (!controller.signal.aborted && !sessionSignal().aborted) void journal.refresh();
      }
    }
  }

  function openAnalyticsKey(id: string, { days, result }: { days: string; result: string }) {
    const key = keys.find(row => row.id === String(id));
    if (!key) return;
    keySearch.value = '';
    keyStatusFilter.value = 'all';
    journal.setFilters(days, result);
    selectedId = key.id;
    showAccess();
    renderKeys();
    renderDetails();
    void journal.refresh();
    journal.focus();
  }

  function applyFilters() {
    if (!keyRequest || !refresh.disabled || keys.length) renderKeys();
  }
  refresh.addEventListener('click', () => { message(notice); void refreshKeys(); });
  keySearch.addEventListener('input', applyFilters);
  keyStatusFilter.addEventListener('change', applyFilters);

  return { start, reset, refreshKeys, openAnalyticsKey };
}
