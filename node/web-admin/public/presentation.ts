function byId(id: string): HTMLElement;
function byId<K extends keyof HTMLElementTagNameMap>(id: string, tag: K): HTMLElementTagNameMap[K];
function byId(id: string, tag?: keyof HTMLElementTagNameMap): HTMLElement {
  const node = document.getElementById(id);
  if (!node) throw new Error('Missing dashboard element ' + id);
  if (tag && node.localName !== tag) throw new Error('Expected ' + tag + ' for dashboard element ' + id);
  return node;
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'Не удалось выполнить запрос.';
}
const dateFormat = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'medium' });
const numberFormat = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });
const operations = new Map(Object.entries({
  GetIndexStatus: 'Проверка поискового индекса',
  StreamDatabaseAll: 'Загрузка каталога баз',
  StreamSearch: 'Поиск по базам',
  GetCapabilities: 'Проверка доступности записей',
  ListFiles: 'Просмотр файлов записи',
  ListRecords: 'Просмотр списка записей',
  CreateRecord: 'Создание записи',
  UpdateRecord: 'Изменение записи',
  DeleteRecord: 'Удаление записи',
  UploadFiles: 'Добавление файлов',
  DownloadFile: 'Скачивание файла',
  RemoveFile: 'Удаление файла',
}));
const modules = new Map([['search', 'Поиск'], ['catalog', 'Каталог'], ['records', 'Записи'], ['workspace', 'Рабочие таблицы']]);
const results = new Map([
  [0, 'Успешно'], [1, 'Отменено'], [2, 'Неизвестная ошибка'], [3, 'Некорректный запрос'],
  [4, 'Тайм-аут'], [5, 'Не найдено'], [6, 'Уже существует'], [7, 'Доступ запрещён'], [8, 'Лимит превышен'],
  [9, 'Условия не выполнены'], [10, 'Прервано'], [11, 'Вне диапазона'], [12, 'Не поддерживается'],
  [13, 'Ошибка сервера'], [14, 'Недоступно'], [15, 'Потеря данных'], [16, 'Ошибка авторизации'],
]);

export function protectPendingDialog(dialog: HTMLDialogElement, form: HTMLFormElement) {
  dialog.addEventListener('cancel', event => {
    if (form.dataset.pending === 'true') event.preventDefault();
  });
}

export function setPending(form: HTMLFormElement, pending: boolean) {
  form.dataset.pending = String(pending);
  for (const control of form.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | HTMLButtonElement>('button, input, select, textarea')) control.disabled = pending;
}

function message(node: HTMLElement, text = '', error = false) {
  node.textContent = text;
  node.classList.toggle('error', error);
  node.hidden = !text;
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function timestamp(value: string | null) {
  if (!value) return '—';
  if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)) {
    const date = new Date(value);
    if (!Number.isNaN(date.getTime())) return dateFormat.format(date);
  }
  return String(value).replace(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.\d+)?$/, '$3.$2.$1, $4');
}

export { byId, element, message, timestamp, numberFormat, operations, modules, results };
