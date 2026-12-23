import { responses } from './responses.ts';
import type { Requests } from './contracts.ts';
import { byId, errorMessage, message, protectPendingDialog, setPending } from './presentation.ts';

export function createCatalogTypes({ authenticatedRequest, sessionSignal }: Requests, catalogNotice: HTMLElement) {
  const catalogTypesDialog = byId('catalog-types-dialog', 'dialog');
  const catalogTypeForm = byId('catalog-type-form', 'form');
  const catalogTypeName = byId('catalog-type-name', 'input');
  const catalogTypesMessage = byId('catalog-types-message');

  function resetCatalogTypeForm() {
    catalogTypeForm.reset();
    setPending(catalogTypeForm, false);
    message(catalogTypesMessage);
  }

  byId('catalog-types-open', 'button').addEventListener('click', () => {
    resetCatalogTypeForm();
    message(catalogNotice);
    catalogTypesDialog.showModal();
    catalogTypeName.focus();
  });
  byId('catalog-types-cancel', 'button').addEventListener('click', () => catalogTypesDialog.close());
  protectPendingDialog(catalogTypesDialog, catalogTypeForm);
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
      const { type } = await authenticatedRequest(responses.type, '/api/catalog/types', { method: 'POST', data: { name } });
      if (signal.aborted) return;
      catalogTypesDialog.close();
      message(catalogNotice, 'Тип «' + type + '» добавлен.');
    } catch (error) {
      if (!signal.aborted) message(catalogTypesMessage, errorMessage(error), true);
    } finally {
      if (!signal.aborted) {
        setPending(catalogTypeForm, false);
        if (catalogTypesDialog.open) catalogTypeName.focus();
      }
    }
  });

  return function reset() {
    if (catalogTypesDialog.open) catalogTypesDialog.close();
    resetCatalogTypeForm();
  };
}
