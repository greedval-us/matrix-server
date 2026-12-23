import { responses } from './responses.ts';
import type { Requests, FieldLabel } from './contracts.ts';
import { byId, errorMessage, element, message, protectPendingDialog, setPending } from './presentation.ts';
import { createPagedList } from './pagedList.ts';

export function createFieldLabels(requests: Requests) {
  const { authenticatedRequest, sessionSignal } = requests;
  const list = createPagedList(requests, {
    prefix: 'field-label', endpoint: '/api/field-labels', check: responses.labels,
    row: fieldLabelRow, focusAttribute: 'data-field-key',
    loading: 'Загружаем поля…', empty: 'Подписей полей пока нет.',
    noResults: 'По этому запросу поля не найдены.',
  });
  const fieldLabelDialog = byId('field-label-dialog', 'dialog');
  const fieldLabelForm = byId('field-label-form', 'form');
  const fieldLabelValue = byId('field-label-value', 'input');
  const fieldLabelEditMessage = byId('field-label-edit-message');
  let fieldLabelDraft: FieldLabel | undefined;
  function resetFieldLabelEditor() {
    fieldLabelDraft = undefined;
    fieldLabelForm.reset();
    setPending(fieldLabelForm, false);
    byId('field-label-edit-key').textContent = '';
    message(fieldLabelEditMessage);
  }

  function resetFieldLabels() {
    list.reset();
    if (fieldLabelDialog.open) fieldLabelDialog.close();
    resetFieldLabelEditor();
  }

  function fieldLabelRow(row: FieldLabel) {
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

  byId('field-label-cancel', 'button').addEventListener('click', () => fieldLabelDialog.close());
  protectPendingDialog(fieldLabelDialog, fieldLabelForm);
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
      await authenticatedRequest(responses.label, '/api/field-labels/' + encodeURIComponent(key), { method: 'POST', data: { label } });
      if (signal.aborted) return;
      fieldLabelDialog.close();
      message(list.notice, 'Подпись сохранена.');
      void list.refresh(undefined, key);
    } catch (error) {
      if (!signal.aborted) message(fieldLabelEditMessage, errorMessage(error), true);
    } finally {
      if (!signal.aborted) {
        setPending(fieldLabelForm, false);
        if (fieldLabelDialog.open) fieldLabelValue.focus();
      }
    }
  });

  return { notice: list.notice, refresh: list.refresh, reset: resetFieldLabels, cancel: list.cancel };
}
