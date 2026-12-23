import { responses } from './responses.ts';
import type { Requests, CatalogRow } from './contracts.ts';
import { element } from './presentation.ts';
import { createPagedList } from './pagedList.ts';
import { createCatalogEditor } from './catalogEditor.ts';
import { createCatalogTypes } from './catalogTypes.ts';

export function createCatalog(requests: Requests) {
  const list = createPagedList(requests, {
    prefix: 'catalog', endpoint: '/api/catalog', check: responses.catalogPage,
    row: catalogTableRow, focusAttribute: 'data-catalog-id',
    loading: 'Загружаем каталог…', empty: 'В каталоге пока нет баз.',
    noResults: 'По этому запросу базы не найдены.',
  });
  const editor = createCatalogEditor(requests, list);
  const resetTypes = createCatalogTypes(requests, list.notice);

  function catalogTableRow(row: CatalogRow) {
    const tr = element('tr');
    const title = element('td');
    title.append(element('strong', row.name || '—'), element('span', row.name_table, 'catalog-table-name'));
    const edit = element('button', 'Изменить', 'button');
    edit.type = 'button';
    edit.dataset.catalogId = row.id;
    edit.setAttribute('aria-label', 'Изменить базу «' + (row.name || row.name_table) + '»');
    edit.addEventListener('click', () => void editor.open(row.id));
    const action = element('td');
    action.append(edit);
    tr.append(element('td', row.id, 'catalog-id'), title,
      element('td', row.country || '—', 'catalog-extra'), element('td', row.type || '—', 'catalog-extra'), action);
    return tr;
  }

  function reset() {
    list.reset();
    editor.reset();
    resetTypes();
  }

  return { notice: list.notice, refresh: list.refresh, cancel: list.cancel, reset };
}
