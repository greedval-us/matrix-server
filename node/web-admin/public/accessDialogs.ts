import { responses } from './responses.ts';
import type { AccessKey, Requests } from './contracts.ts';
import { byId, errorMessage, message, setPending, protectPendingDialog } from './presentation.ts';

interface DialogOptions extends Requests {
  notice: HTMLElement;
  selectedKey(): AccessKey | undefined;
  issued(id: string): void;
  renamed(id: string, label: string): void;
  revoked(id: string): void;
}

export function createAccessDialogs(options: DialogOptions) {
  const { notice, authenticatedRequest, sessionSignal } = options;
  const issueDialog = byId('issue-dialog', 'dialog');
  const issueForm = byId('issue-form', 'form');
  const issuedView = byId('issued-view');
  const issuedKey = byId('issued-key', 'input');
  const renameDialog = byId('rename-dialog', 'dialog');
  const renameForm = byId('rename-form', 'form');
  const renameLabel = byId('rename-label', 'input');
  const revokeDialog = byId('revoke-dialog', 'dialog');
  const revokeForm = byId('revoke-form', 'form');
  const revokeButton = byId('open-revoke', 'button');
  let revokeId = '';
  let renameId = '';

  function reset() {
    issuedKey.value = '';
    byId('issued-label').textContent = '';
    renameLabel.value = '';
    if (issueDialog.open) issueDialog.close();
    if (renameDialog.open) renameDialog.close();
    if (revokeDialog.open) revokeDialog.close();
    byId('revoke-label').textContent = '';
    revokeId = renameId = '';
  }

  byId('open-issue', 'button').addEventListener('click', () => {
    message(notice);
    byId('issue-title').textContent = 'Выпустить ключ';
    issueForm.hidden = false;
    issuedView.hidden = true;
    message(byId('issue-error'));
    issueDialog.showModal();
    byId('key-label', 'input').focus();
  });

  protectPendingDialog(issueDialog, issueForm);
  issueDialog.addEventListener('close', () => {
    issuedKey.value = '';
    byId('issued-label').textContent = '';
    issueForm.reset();
    message(byId('copy-feedback'));
  });
  byId('cancel-issue', 'button').addEventListener('click', () => issueDialog.close());
  byId('close-issued', 'button').addEventListener('click', () => issueDialog.close());

  issueForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const label = byId('key-label', 'input').value.trim();
    if (!label) { message(byId('issue-error'), 'Введите имя ключа.', true); return; }
    const signal = sessionSignal();
    message(byId('issue-error'));
    setPending(issueForm, true);
    try {
      const issued = await authenticatedRequest(responses.issued, '/api/keys', { method: 'POST', data: { label } });
      if (signal.aborted) return;
      issuedKey.value = issued.apiKey;
      byId('issued-label').textContent = issued.label;
      byId('issue-title').textContent = 'Ключ №' + issued.id + ' выпущен';
      issueForm.hidden = true;
      issuedView.hidden = false;
      byId('copy-key', 'button').focus();
      options.issued(issued.id);
    } catch (error) {
      if (!signal.aborted) message(byId('issue-error'), errorMessage(error), true);
    } finally { setPending(issueForm, false); }
  });

  byId('copy-key', 'button').addEventListener('click', async () => {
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

  byId('open-rename', 'button').addEventListener('click', () => {
    const key = options.selectedKey();
    if (!key) return;
    renameId = key.id;
    renameLabel.value = key.label;
    message(byId('rename-error'));
    renameDialog.showModal();
    renameLabel.select();
  });
  byId('cancel-rename', 'button').addEventListener('click', () => renameDialog.close());
  protectPendingDialog(renameDialog, renameForm);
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
      const updated = await authenticatedRequest(responses.renamed, '/api/keys/' + encodeURIComponent(id) + '/rename', { method: 'POST', data: { label } });
      if (signal.aborted) return;
      renameDialog.close();
      options.renamed(id, updated.label);
      message(notice, 'Имя ключа №' + id + ' изменено.');
    } catch (error) {
      if (!signal.aborted) message(errorNotice, errorMessage(error), true);
    } finally { setPending(renameForm, false); }
  });

  revokeButton.addEventListener('click', () => {
    const key = options.selectedKey();
    if (!key || key.revoked_at) return;
    revokeId = key.id;
    byId('revoke-label').textContent = '№' + key.id + ' ' + key.label;
    message(byId('revoke-error'));
    revokeDialog.showModal();
  });
  byId('cancel-revoke', 'button').addEventListener('click', () => revokeDialog.close());
  protectPendingDialog(revokeDialog, revokeForm);
  revokeForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const id = revokeId;
    const signal = sessionSignal();
    message(byId('revoke-error'));
    setPending(revokeForm, true);
    try {
      const { revoked } = await authenticatedRequest(responses.revoked, '/api/keys/' + encodeURIComponent(id) + '/revoke', { method: 'POST', data: {} });
      if (signal.aborted) return;
      revokeDialog.close();
      message(notice, revoked ? 'Ключ №' + id + ' отозван.' : 'Ключ №' + id + ' уже был отозван.');
      options.revoked(id);
    } catch (error) {
      if (!signal.aborted) message(byId('revoke-error'), errorMessage(error), true);
    } finally { setPending(revokeForm, false); }
  });

  return { reset, revokeButton };
}
