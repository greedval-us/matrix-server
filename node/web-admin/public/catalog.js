import { byId, element, message, numberFormat, setPending } from './presentation.js';

export function createCatalog({ authenticatedRequest, sessionSignal }) {
  const catalogSearch = byId('catalog-search');
  const catalogNotice = byId('catalog-notice');
  const catalogMessage = byId('catalog-message');
  const catalogTable = byId('catalog-table');
  const catalogRows = byId('catalog-rows');
  const catalogPagination = byId('catalog-pagination');
  const catalogPrev = byId('catalog-prev');
  const catalogNext = byId('catalog-next');
  const catalogEditDialog = byId('catalog-edit-dialog');
  const catalogEditForm = byId('catalog-edit-form');
  const catalogEditFields = byId('catalog-edit-fields');
  const catalogEditMessage = byId('catalog-edit-message');
  const catalogEditCancel = byId('catalog-edit-cancel');
  const catalogEditSave = byId('catalog-edit-save');
  const catalogEditTitle = byId('catalog-edit-title');
  const catalogImportFields = byId('catalog-import-fields');
  const catalogImportFolder = byId('catalog-import-folder');
  const catalogImportBack = byId('catalog-import-back');
  const catalogImportSelection = byId('catalog-import-selection');
  const catalogTypeSelect = byId('catalog-field-type');
  const catalogTypesDialog = byId('catalog-types-dialog');
  const catalogTypeForm = byId('catalog-type-form');
  const catalogTypeName = byId('catalog-type-name');
  const catalogTypesMessage = byId('catalog-types-message');
  const catalogFields = ['name', 'info', 'relevance_date', 'country', 'type', 'trust'];
  let catalogListRequest;
  let catalogEditRequest;
  let catalogQuery = '';
  let catalogPage = 1;
  let catalogLastPage = 1;
  let catalogDraft;
  function resetCatalogEditor() {
    catalogEditRequest?.abort();
    catalogDraft = undefined;
    catalogEditForm.reset();
    setPending(catalogEditForm, false);
    catalogEditFields.hidden = true;
    catalogImportFields.hidden = true;
    catalogImportBack.hidden = true;
    catalogImportSelection.textContent = '';
    byId('catalog-field-name').required = false;
    catalogEditSave.hidden = true;
    byId('catalog-edit-id').textContent = '';
    byId('catalog-edit-table').textContent = '';
    message(catalogEditMessage);
  }

  function resetCatalogTypeForm() {
    catalogTypeForm.reset();
    setPending(catalogTypeForm, false);
    message(catalogTypesMessage);
  }

  function resetCatalog() {
    catalogListRequest?.abort();
    catalogQuery = '';
    catalogPage = 1;
    catalogLastPage = 1;
    catalogSearch.value = '';
    catalogRows.replaceChildren();
    catalogTable.hidden = true;
    catalogPagination.hidden = true;
    byId('catalog-count').textContent = '';
    message(catalogNotice);
    message(catalogMessage);
    if (catalogEditDialog.open) catalogEditDialog.close();
    resetCatalogEditor();
    if (catalogTypesDialog.open) catalogTypesDialog.close();
    resetCatalogTypeForm();
  }

  function catalogTableRow(row) {
    const tr = element('tr');
    const title = element('td');
    title.append(element('strong', row.name || '—'), element('span', row.name_table, 'catalog-table-name'));
    const edit = element('button', 'Изменить', 'button');
    edit.type = 'button';
    edit.dataset.catalogId = row.id;
    edit.setAttribute('aria-label', 'Изменить базу «' + (row.name || row.name_table) + '»');
    edit.addEventListener('click', () => void openCatalogEditor(String(row.id)));
    const action = element('td');
    action.append(edit);
    tr.append(element('td', row.id, 'catalog-id'), title,
      element('td', row.country || '—', 'catalog-extra'), element('td', row.type || '—', 'catalog-extra'), action);
    return tr;
  }

  async function loadCatalog(page = catalogPage) {
    catalogListRequest?.abort();
    const controller = new AbortController();
    catalogListRequest = controller;
    const focused = document.activeElement;
    const focusedId = focused?.dataset.catalogId;
    const wasPaging = focused === catalogPrev || focused === catalogNext;
    catalogTable.hidden = true;
    catalogPagination.hidden = true;
    catalogRows.replaceChildren();
    message(catalogMessage, 'Загружаем каталог…');
    const params = new URLSearchParams({ page: String(page) });
    if (catalogQuery) params.set('q', catalogQuery);
    try {
      const result = await authenticatedRequest('/api/catalog?' + params, { signal: controller.signal });
      if (controller.signal.aborted || sessionSignal().aborted) return;
      const { rows, total, page: current, pageSize } = result;
      catalogLastPage = Math.max(1, Math.ceil(total / pageSize));
      if (current > catalogLastPage) {
        void loadCatalog(catalogLastPage);
        return;
      }
      catalogPage = current;
      if (!rows.length) {
        message(catalogMessage, catalogQuery ? 'По этому запросу базы не найдены.' : 'В каталоге пока нет баз.');
        return;
      }
      const offset = (catalogPage - 1) * pageSize;
      catalogRows.replaceChildren(...rows.map(catalogTableRow));
      byId('catalog-count').textContent = `${numberFormat.format(offset + 1)}–${numberFormat.format(offset + rows.length)} из ${numberFormat.format(total)}`;
      catalogPrev.disabled = catalogPage === 1;
      catalogNext.disabled = catalogPage >= catalogLastPage;
      catalogTable.scrollTop = 0;
      catalogTable.hidden = false;
      catalogPagination.hidden = false;
      message(catalogMessage);
      if (document.activeElement === document.body) {
        if (focusedId) {
          const rowButton = [...catalogRows.querySelectorAll('button')].find((button) => button.dataset.catalogId === focusedId);
          (rowButton || catalogSearch).focus({ preventScroll: true });
        } else if (wasPaging) {
          catalogTable.focus({ preventScroll: true });
        }
      }
    } catch (error) {
      if (!controller.signal.aborted && !sessionSignal().aborted) message(catalogMessage, error.message, true);
    }
  }

  function renderCatalogTypeOptions(types, current) {
    const emptyOption = element('option', 'Не указан');
    emptyOption.value = '';
    const options = types.map((type) => {
      const option = element('option', type);
      option.value = type;
      return option;
    });
    if (current && !types.includes(current)) {
      const currentOption = element('option', current + ' (нет в списке)');
      currentOption.value = current;
      currentOption.disabled = true;
      options.unshift(currentOption);
    }
    catalogTypeSelect.replaceChildren(emptyOption, ...options);
  }

  async function openCatalogEditor(id) {
    resetCatalogEditor();
    const create = id === undefined;
    byId('catalog-edit-identity').hidden = create;
    byId('catalog-create-access').hidden = !create;
    byId('catalog-field-name').required = create;
    catalogEditTitle.textContent = create ? 'Добавить базу · 1 из 2' : 'Редактировать базу';
    catalogEditSave.textContent = create ? 'Далее' : 'Сохранить';
    const controller = new AbortController();
    catalogEditRequest = controller;
    message(catalogEditMessage, 'Загружаем метаданные…');
    catalogEditDialog.showModal();
    catalogEditCancel.focus();
    try {
      const options = { signal: controller.signal };
      const [{ row }, { types }] = await Promise.all([
        create ? { row: {} } : authenticatedRequest('/api/catalog/' + encodeURIComponent(id), options),
        authenticatedRequest('/api/catalog/types', options),
      ]);
      if (controller.signal.aborted || !catalogEditDialog.open) return;
      byId('catalog-edit-id').textContent = row.id ?? '';
      byId('catalog-edit-table').textContent = row.name_table ?? '';
      renderCatalogTypeOptions(types, row.type);
      const values = {};
      for (const field of catalogFields) {
        const input = catalogEditForm.elements.namedItem(field);
        input.value = row[field] ?? '';
        values[field] = input.value;
      }
      catalogDraft = { id, values, create };
      catalogEditFields.hidden = false;
      catalogEditSave.hidden = false;
      message(catalogEditMessage);
      byId('catalog-field-name').focus();
    } catch (error) {
      if (!controller.signal.aborted && catalogEditDialog.open) message(catalogEditMessage, error.message, true);
    }
  }

  byId('catalog-search-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const query = catalogSearch.value.trim();
    if ([...query].length > 255) {
      message(catalogMessage, 'Сократите запрос до 255 символов.', true);
      return;
    }
    message(catalogNotice);
    catalogQuery = query;
    void loadCatalog(1);
  });
  catalogPrev.addEventListener('click', () => {
    if (catalogPage > 1) void loadCatalog(catalogPage - 1);
  });
  catalogNext.addEventListener('click', () => {
    if (catalogPage < catalogLastPage) void loadCatalog(catalogPage + 1);
  });

  byId('catalog-types-open').addEventListener('click', () => {
    resetCatalogTypeForm();
    message(catalogNotice);
    catalogTypesDialog.showModal();
    catalogTypeName.focus();
  });
  byId('catalog-types-cancel').addEventListener('click', () => catalogTypesDialog.close());
  catalogTypesDialog.addEventListener('cancel', (event) => {
    if (catalogTypeForm.dataset.pending === 'true') event.preventDefault();
  });
  catalogTypesDialog.addEventListener('close', () => {
    if (!catalogTypesDialog.open) resetCatalogTypeForm();
  });
  catalogTypeForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (catalogTypeForm.dataset.pending === 'true') return;
    const name = catalogTypeName.value.trim();
    if (!name) {
      message(catalogTypesMessage, 'Введите название типа.', true);
      catalogTypeName.focus();
      return;
    }
    const signal = sessionSignal();
    message(catalogTypesMessage);
    setPending(catalogTypeForm, true);
    try {
      const { type } = await authenticatedRequest('/api/catalog/types', { method: 'POST', data: { name } });
      if (signal.aborted) return;
      catalogTypesDialog.close();
      message(catalogNotice, 'Тип «' + type + '» добавлен.');
    } catch (error) {
      if (!signal.aborted) message(catalogTypesMessage, error.message, true);
    } finally {
      if (!signal.aborted) {
        setPending(catalogTypeForm, false);
        if (catalogTypesDialog.open) catalogTypeName.focus();
      }
    }
  });

  function showCatalogImportStep(chooseFolder) {
    catalogEditTitle.textContent = chooseFolder ? 'Добавить базу · 2 из 2' : 'Добавить базу · 1 из 2';
    catalogEditFields.hidden = chooseFolder;
    catalogImportFields.hidden = !chooseFolder;
    catalogImportBack.hidden = !chooseFolder;
    catalogEditSave.textContent = chooseFolder ? 'Добавить базу' : 'Далее';
    message(catalogEditMessage);
    (chooseFolder ? catalogImportFolder : byId('catalog-field-name')).focus();
  }

  function selectedJsonFiles() {
    return Array.from(catalogImportFolder.files).filter(file => /\.json$/i.test(file.name));
  }

  catalogImportFolder.addEventListener('change', () => {
    if (catalogDraft) catalogDraft.importId = undefined;
    message(catalogEditMessage);
    const count = selectedJsonFiles().length;
    catalogImportSelection.textContent = count ? 'Выбрано файлов JSON: ' + numberFormat.format(count) : '';
    if (catalogImportFolder.files.length && !count) {
      message(catalogEditMessage, 'В выбранной папке нет файлов .json.', true);
    }
  });

  async function importCatalog(metadata) {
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
      const result = await authenticatedRequest('/api/catalog/import', { method: 'POST', data: payload, importId: catalogDraft.importId });
      if (signal.aborted) return;
      const { row, rows, files: fileCount, newFields } = result;
      catalogEditDialog.close();
      catalogSearch.value = catalogQuery = row.name_table;
      message(catalogNotice, 'База «' + metadata.name + '» добавлена. Таблица ' + row.name_table + ' (№' + row.id
        + '). Файлов: ' + numberFormat.format(fileCount) + ', записей: ' + numberFormat.format(rows)
        + ', новых полей: ' + numberFormat.format(newFields) + '. Для поиска по базе запустите индексацию.');
      void loadCatalog(1);
    } catch (error) {
      if (!signal.aborted) message(catalogEditMessage, error.message, true);
    } finally {
      if (!signal.aborted) {
        setPending(catalogEditForm, false);
        if (catalogEditDialog.open) catalogEditSave.focus();
      }
    }
  }

  byId('catalog-create-open').addEventListener('click', () => void openCatalogEditor());
  catalogImportBack.addEventListener('click', () => showCatalogImportStep(false));
  catalogEditCancel.addEventListener('click', () => catalogEditDialog.close());
  catalogEditDialog.addEventListener('cancel', (event) => {
    if (catalogEditForm.dataset.pending === 'true') event.preventDefault();
  });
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
    const changes = {};
    const fields = catalogDraft.create ? [...catalogFields, 'access_level'] : catalogFields;
    for (const field of fields) {
      const input = catalogEditForm.elements.namedItem(field);
      const value = catalogDraft.create ? input.value.trim() : input.value;
      if (catalogDraft.create && field === 'name' && !value) {
        message(catalogEditMessage, 'Введите название базы.', true);
        input.focus();
        return;
      }
      if (catalogDraft.create ? !value : value === catalogDraft.values[field]) continue;
      const tooLong = field === 'info' ? new TextEncoder().encode(value).length > 65_535 : [...value].length > 255;
      if (tooLong) {
        message(catalogEditMessage, field === 'info' ? 'Описание должно занимать не более 65 535 байт.' : 'Сократите значение поля до 255 символов.', true);
        input.focus();
        return;
      }
      changes[field] = value === '' ? null : value;
    }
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
    const signal = sessionSignal();
    message(catalogEditMessage);
    setPending(catalogEditForm, true);
    try {
      await authenticatedRequest('/api/catalog/' + encodeURIComponent(id), { method: 'POST', data: { changes } });
      if (signal.aborted) return;
      catalogEditDialog.close();
      message(catalogNotice, 'Изменения базы №' + id + ' сохранены.');
      void loadCatalog();
    } catch (error) {
      if (!signal.aborted) message(catalogEditMessage, error.message, true);
    } finally {
      if (!signal.aborted) setPending(catalogEditForm, false);
    }
  });

  return {
    notice: catalogNotice,
    refresh: loadCatalog,
    reset: resetCatalog,
    cancel: () => catalogListRequest?.abort(),
  };
}
