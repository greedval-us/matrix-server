import { byId, element, message, numberFormat, setPending } from './presentation.js';

export function createFieldLabels({ authenticatedRequest, sessionSignal }) {
  const fieldLabelSearch = byId('field-label-search');
  const fieldLabelNotice = byId('field-label-notice');
  const fieldLabelMessage = byId('field-label-message');
  const fieldLabelTable = byId('field-label-table');
  const fieldLabelRows = byId('field-label-rows');
  const fieldLabelPagination = byId('field-label-pagination');
  const fieldLabelPrev = byId('field-label-prev');
  const fieldLabelNext = byId('field-label-next');
  const fieldLabelDialog = byId('field-label-dialog');
  const fieldLabelForm = byId('field-label-form');
  const fieldLabelValue = byId('field-label-value');
  const fieldLabelEditMessage = byId('field-label-edit-message');
  let fieldLabelRequest;
  let fieldLabelQuery = '';
  let fieldLabelPage = 1;
  let fieldLabelLastPage = 1;
  let fieldLabelDraft;
  function resetFieldLabelEditor() {
    fieldLabelDraft = undefined;
    fieldLabelForm.reset();
    setPending(fieldLabelForm, false);
    byId('field-label-edit-key').textContent = '';
    message(fieldLabelEditMessage);
  }

  function resetFieldLabels() {
    fieldLabelRequest?.abort();
    fieldLabelQuery = '';
    fieldLabelPage = 1;
    fieldLabelLastPage = 1;
    fieldLabelSearch.value = '';
    fieldLabelRows.replaceChildren();
    fieldLabelTable.hidden = true;
    fieldLabelPagination.hidden = true;
    byId('field-label-count').textContent = '';
    message(fieldLabelNotice);
    message(fieldLabelMessage);
    if (fieldLabelDialog.open) fieldLabelDialog.close();
    resetFieldLabelEditor();
  }

  function fieldLabelRow(row) {
    const tr = element('tr');
    const title = element('td');
    title.append(element('strong', row.label));
    const key = element('td');
    key.append(element('code', row.field_key, 'catalog-table-name'));
    const edit = element('button', 'Изменить', 'button');
    edit.type = 'button';
    edit.dataset.fieldKey = row.field_key;
    edit.setAttribute('aria-label', 'Изменить подпись поля «' + row.field_key + '»');
    edit.addEventListener('click', () => {
      resetFieldLabelEditor();
      fieldLabelDraft = row;
      byId('field-label-edit-key').textContent = row.field_key;
      fieldLabelValue.value = row.label;
      fieldLabelDialog.showModal();
      fieldLabelValue.focus();
    });
    const action = element('td');
    action.append(edit);
    tr.append(title, key, action);
    return tr;
  }

  async function loadFieldLabels(page = fieldLabelPage, savedKey) {
    fieldLabelRequest?.abort();
    const controller = new AbortController();
    fieldLabelRequest = controller;
    const focused = document.activeElement;
    const paging = focused === fieldLabelPrev || focused === fieldLabelNext;
    fieldLabelTable.hidden = true;
    fieldLabelPagination.hidden = true;
    fieldLabelRows.replaceChildren();
    message(fieldLabelMessage, 'Загружаем поля…');
    const params = new URLSearchParams({ page: String(page) });
    if (fieldLabelQuery) params.set('q', fieldLabelQuery);
    try {
      const { rows, total, page: current, pageSize } = await authenticatedRequest(
        '/api/field-labels?' + params, { signal: controller.signal },
      );
      if (controller.signal.aborted || sessionSignal().aborted) return;
      fieldLabelLastPage = Math.max(1, Math.ceil(total / pageSize));
      if (current > fieldLabelLastPage) {
        void loadFieldLabels(fieldLabelLastPage, savedKey);
        return;
      }
      fieldLabelPage = current;
      if (!rows.length) {
        message(fieldLabelMessage, fieldLabelQuery ? 'По этому запросу поля не найдены.' : 'Подписей полей пока нет.');
        if (document.activeElement === document.body && (savedKey || paging)) fieldLabelSearch.focus();
        return;
      }
      const offset = (current - 1) * pageSize;
      byId('field-label-count').textContent =
        `${numberFormat.format(offset + 1)}–${numberFormat.format(offset + rows.length)} из ${numberFormat.format(total)}`;
      fieldLabelRows.replaceChildren(...rows.map(fieldLabelRow));
      fieldLabelPrev.disabled = current === 1;
      fieldLabelNext.disabled = current >= fieldLabelLastPage;
      fieldLabelTable.scrollTop = 0;
      fieldLabelTable.hidden = false;
      fieldLabelPagination.hidden = false;
      message(fieldLabelMessage);
      if (document.activeElement === document.body) {
        if (savedKey) {
          const edit = [...fieldLabelRows.querySelectorAll('button')].find(button => button.dataset.fieldKey === savedKey);
          (edit || fieldLabelSearch).focus();
        } else if (paging) fieldLabelTable.focus({ preventScroll: true });
      }
    } catch (error) {
      if (!controller.signal.aborted && !sessionSignal().aborted) {
        message(fieldLabelMessage, error.message, true);
        if (document.activeElement === document.body && (savedKey || paging)) fieldLabelSearch.focus();
      }
    }
  }

  byId('field-label-search-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const query = fieldLabelSearch.value.trim();
    if ([...query].length > 255) {
      message(fieldLabelNotice, 'Сократите запрос до 255 символов.', true);
      fieldLabelSearch.focus();
      return;
    }
    message(fieldLabelNotice);
    fieldLabelQuery = query;
    void loadFieldLabels(1);
  });
  fieldLabelPrev.addEventListener('click', () => {
    if (fieldLabelPage > 1) void loadFieldLabels(fieldLabelPage - 1);
  });
  fieldLabelNext.addEventListener('click', () => {
    if (fieldLabelPage < fieldLabelLastPage) void loadFieldLabels(fieldLabelPage + 1);
  });
  byId('field-label-cancel').addEventListener('click', () => fieldLabelDialog.close());
  fieldLabelDialog.addEventListener('cancel', (event) => {
    if (fieldLabelForm.dataset.pending === 'true') event.preventDefault();
  });
  fieldLabelDialog.addEventListener('close', () => {
    if (!fieldLabelDialog.open) resetFieldLabelEditor();
  });
  fieldLabelForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!fieldLabelDraft || fieldLabelForm.dataset.pending === 'true') return;
    const label = fieldLabelValue.value.trim();
    if (!label || [...label].length > 255) {
      message(fieldLabelEditMessage, 'Введите подпись длиной от 1 до 255 символов.', true);
      fieldLabelValue.focus();
      return;
    }
    const { field_key: key, label: current } = fieldLabelDraft;
    if (label === current) {
      message(fieldLabelEditMessage, 'Изменений нет.');
      return;
    }
    const signal = sessionSignal();
    message(fieldLabelEditMessage);
    setPending(fieldLabelForm, true);
    try {
      await authenticatedRequest('/api/field-labels/' + encodeURIComponent(key), { method: 'POST', data: { label } });
      if (signal.aborted) return;
      fieldLabelDialog.close();
      message(fieldLabelNotice, 'Подпись сохранена.');
      void loadFieldLabels(fieldLabelPage, key);
    } catch (error) {
      if (!signal.aborted) message(fieldLabelEditMessage, error.message, true);
    } finally {
      if (!signal.aborted) {
        setPending(fieldLabelForm, false);
        if (fieldLabelDialog.open) fieldLabelValue.focus();
      }
    }
  });

  return {
    notice: fieldLabelNotice,
    refresh: loadFieldLabels,
    reset: resetFieldLabels,
    cancel: () => fieldLabelRequest?.abort(),
  };
}
