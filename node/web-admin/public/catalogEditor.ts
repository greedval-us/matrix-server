import { responses } from './responses.ts';
import type { Requests, CatalogRow } from './contracts.ts';
import { byId, errorMessage, message, numberFormat, protectPendingDialog, setPending } from './presentation.ts';
import { catalogChanges, catalogFields, catalogInput, renderCatalogTypeOptions, type Changes, type Draft } from './catalogForm.ts';

interface EditorList {
  notice: HTMLElement;
  filter(query: string): Promise<void>;
  refresh(): Promise<void>;
}

export function createCatalogEditor({ authenticatedRequest, sessionSignal }: Requests, list: EditorList) {
  const catalogEditDialog = byId('catalog-edit-dialog', 'dialog');
  const catalogEditForm = byId('catalog-edit-form', 'form');
  const catalogEditFields = byId('catalog-edit-fields', 'fieldset');
  const catalogEditMessage = byId('catalog-edit-message');
  const catalogEditCancel = byId('catalog-edit-cancel', 'button');
  const catalogEditSave = byId('catalog-edit-save', 'button');
  const catalogEditTitle = byId('catalog-edit-title');
  const catalogImportFields = byId('catalog-import-fields', 'fieldset');
  const catalogImportFolder = byId('catalog-import-folder', 'input');
  const catalogImportBack = byId('catalog-import-back', 'button');
  const catalogImportSelection = byId('catalog-import-selection');
  const catalogTypeSelect = byId('catalog-field-type', 'select');
  let catalogEditRequest: AbortController | undefined;
  let catalogDraft: Draft | undefined;
  function resetCatalogEditor() {
    catalogEditRequest?.abort();
    catalogDraft = undefined;
    catalogEditForm.reset();
    setPending(catalogEditForm, false);
    catalogEditFields.hidden = true;
    catalogImportFields.hidden = true;
    catalogImportBack.hidden = true;
    catalogImportSelection.textContent = '';
    byId('catalog-field-name', 'input').required = false;
    catalogEditSave.hidden = true;
    byId('catalog-edit-id').textContent = '';
    byId('catalog-edit-table').textContent = '';
    message(catalogEditMessage);
  }

  async function openCatalogEditor(id?: string) {
    resetCatalogEditor();
    const create = id === undefined;
    byId('catalog-edit-identity').hidden = create;
    byId('catalog-create-access').hidden = !create;
    byId('catalog-field-name', 'input').required = create;
    catalogEditTitle.textContent = create ? 'Добавить базу · 1 из 2' : 'Редактировать базу';
    catalogEditSave.textContent = create ? 'Далее' : 'Сохранить';
    const controller = new AbortController();
    catalogEditRequest = controller;
    message(catalogEditMessage, 'Загружаем метаданные…');
    catalogEditDialog.showModal();
    catalogEditCancel.focus();
    try {
      const options = { signal: controller.signal };
      const draft: Partial<CatalogRow> = {};
      const [{ row }, { types }] = await Promise.all([
        create ? { row: draft } : authenticatedRequest(responses.catalogRow, '/api/catalog/' + encodeURIComponent(id), options),
        authenticatedRequest(responses.types, '/api/catalog/types', options),
      ]);
      if (controller.signal.aborted || !catalogEditDialog.open) return;
      byId('catalog-edit-id').textContent = row.id ?? '';
      byId('catalog-edit-table').textContent = row.name_table ?? '';
      renderCatalogTypeOptions(catalogTypeSelect, types, row.type);
      const values: Record<string, string> = {};
      for (const field of catalogFields) {
        const input = catalogInput(catalogEditForm, field);
        input.value = row[field] ?? '';
        values[field] = input.value;
      }
      catalogDraft = { id, values, create };
      catalogEditFields.hidden = false;
      catalogEditSave.hidden = false;
      message(catalogEditMessage);
      byId('catalog-field-name', 'input').focus();
    } catch (error) {
      if (!controller.signal.aborted && catalogEditDialog.open) message(catalogEditMessage, errorMessage(error), true);
    }
  }

  function showCatalogImportStep(chooseFolder: boolean) {
    catalogEditTitle.textContent = chooseFolder ? 'Добавить базу · 2 из 2' : 'Добавить базу · 1 из 2';
    catalogEditFields.hidden = chooseFolder;
    catalogImportFields.hidden = !chooseFolder;
    catalogImportBack.hidden = !chooseFolder;
    catalogEditSave.textContent = chooseFolder ? 'Добавить базу' : 'Далее';
    message(catalogEditMessage);
    (chooseFolder ? catalogImportFolder : byId('catalog-field-name', 'input')).focus();
  }

  function selectedJsonFiles() {
    return Array.from(catalogImportFolder.files ?? []).filter(file => /\.json$/i.test(file.name));
  }

  catalogImportFolder.addEventListener('change', () => {
    if (catalogDraft) catalogDraft.importId = undefined;
    message(catalogEditMessage);
    const count = selectedJsonFiles().length;
    catalogImportSelection.textContent = count ? 'Выбрано файлов JSON: ' + numberFormat.format(count) : '';
    if (catalogImportFolder.files?.length && !count) {
      message(catalogEditMessage, 'В выбранной папке нет файлов .json.', true);
    }
  });

  async function importCatalog(metadata?: Changes) {
    if (!catalogDraft || !metadata) return;
    const files = selectedJsonFiles();
    if (!files.length) {
      message(catalogEditMessage, 'Выберите папку хотя бы с одним файлом .json.', true);
      catalogImportFolder.focus();
      return;
    }
    const manifest = { metadata, files: files.map(({ name, size }) => ({ name, size })) };
    const payload = new Blob([JSON.stringify(manifest) + '\n', ...files], { type: 'application/octet-stream' });
    const signal = sessionSignal();
    message(catalogEditMessage, 'Загружаем файлы и добавляем базу…');
    setPending(catalogEditForm, true);
    try {
      catalogDraft.importId ??= crypto.randomUUID();
      const result = await authenticatedRequest(responses.importResult, '/api/catalog/import', { method: 'POST', data: payload, importId: catalogDraft.importId });
      if (signal.aborted) return;
      const { row, rows, files: fileCount, newFields } = result;
      catalogEditDialog.close();
      message(list.notice, 'База «' + metadata.name + '» добавлена. Таблица ' + row.name_table + ' (№' + row.id
        + '). Файлов: ' + numberFormat.format(fileCount) + ', записей: ' + numberFormat.format(rows)
        + ', новых полей: ' + numberFormat.format(newFields) + '. Для поиска по базе запустите индексацию.');
      void list.filter(row.name_table);
    } catch (error) {
      if (!signal.aborted) message(catalogEditMessage, errorMessage(error), true);
    } finally {
      if (!signal.aborted) {
        setPending(catalogEditForm, false);
        if (catalogEditDialog.open) catalogEditSave.focus();
      }
    }
  }

  byId('catalog-create-open', 'button').addEventListener('click', () => void openCatalogEditor());
  catalogImportBack.addEventListener('click', () => showCatalogImportStep(false));
  catalogEditCancel.addEventListener('click', () => catalogEditDialog.close());
  protectPendingDialog(catalogEditDialog, catalogEditForm);
  catalogEditDialog.addEventListener('close', () => {
    if (!catalogEditDialog.open) resetCatalogEditor();
  });
  catalogEditForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!catalogDraft || catalogEditForm.dataset.pending === 'true') return;
    if (catalogDraft.create && !catalogImportFields.hidden) {
      await importCatalog(catalogDraft.metadata);
      return;
    }
    const result = catalogChanges(catalogDraft, field => catalogInput(catalogEditForm, field).value);
    if (result.error !== undefined) {
      message(catalogEditMessage, result.error, true);
      catalogInput(catalogEditForm, result.field).focus();
      return;
    }
    const { changes } = result;
    if (catalogDraft.create) {
      if (JSON.stringify(changes) !== JSON.stringify(catalogDraft.metadata)) catalogDraft.importId = undefined;
      catalogDraft.metadata = changes;
      showCatalogImportStep(true);
      return;
    }
    if (!Object.keys(changes).length) {
      message(catalogEditMessage, 'Изменений нет.');
      return;
    }
    const { id } = catalogDraft;
    if (!id) return;
    const signal = sessionSignal();
    message(catalogEditMessage);
    setPending(catalogEditForm, true);
    try {
      await authenticatedRequest(responses.catalogRow, '/api/catalog/' + encodeURIComponent(id), { method: 'POST', data: { changes } });
      if (signal.aborted) return;
      catalogEditDialog.close();
      message(list.notice, 'Изменения базы №' + id + ' сохранены.');
      void list.refresh();
    } catch (error) {
      if (!signal.aborted) message(catalogEditMessage, errorMessage(error), true);
    } finally {
      if (!signal.aborted) setPending(catalogEditForm, false);
    }
  });

  function reset() {
    if (catalogEditDialog.open) catalogEditDialog.close();
    resetCatalogEditor();
  }
  return { open: openCatalogEditor, reset };
}
