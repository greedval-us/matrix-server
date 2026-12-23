import type { Guard, Page, Requests } from './contracts.ts';
import { byId, errorMessage, message, numberFormat } from './presentation.ts';

interface ListOptions<T> {
  prefix: 'catalog' | 'field-label';
  endpoint: string;
  check: Guard<Page<T>>;
  row: (item: T) => HTMLTableRowElement;
  focusAttribute: 'data-catalog-id' | 'data-field-key';
  loading: string;
  empty: string;
  noResults: string;
}

export function createPagedList<T>({ authenticatedRequest, sessionSignal }: Requests, options: ListOptions<T>) {
  const { prefix, endpoint, check, row, focusAttribute } = options;
  const search = byId(prefix + '-search', 'input');
  const notice = byId(prefix + '-notice');
  const status = byId(prefix + '-message');
  const table = byId(prefix + '-table');
  const rows = byId(prefix + '-rows');
  const count = byId(prefix + '-count');
  const pagination = byId(prefix + '-pagination');
  const prev = byId(prefix + '-prev', 'button');
  const next = byId(prefix + '-next', 'button');
  let request: AbortController | undefined;
  let query = '';
  let current = 1;
  let last = 1;

  function clearRows() {
    table.hidden = true;
    pagination.hidden = true;
    rows.replaceChildren();
    count.textContent = '';
  }

  function reset() {
    request?.abort();
    current = last = 1;
    search.value = query = '';
    clearRows();
    message(notice);
    message(status);
  }

  function render(page: Page<T>) {
    current = page.page;
    if (!page.rows.length) {
      message(status, query ? options.noResults : options.empty);
      return;
    }
    const offset = (current - 1) * page.pageSize;
    rows.replaceChildren(...page.rows.map(row));
    count.textContent = `${numberFormat.format(offset + 1)}–${numberFormat.format(offset + page.rows.length)} из ${numberFormat.format(page.total)}`;
    prev.disabled = current === 1;
    next.disabled = current >= last;
    table.scrollTop = 0;
    table.hidden = false;
    pagination.hidden = false;
    message(status);
  }

  async function refresh(page = current, savedKey?: string): Promise<void> {
    request?.abort();
    request = new AbortController();
    const { signal } = request;
    const focused = document.activeElement;
    const paging = focused === prev || focused === next;
    const key = savedKey ?? (focused && rows.contains(focused) ? focused.getAttribute(focusAttribute) : null);
    clearRows();
    message(status, options.loading);
    const params = new URLSearchParams({ page: String(page) });
    if (query) params.set('q', query);
    try {
      const result = await authenticatedRequest(check, endpoint + '?' + params, { signal });
      if (signal.aborted || sessionSignal().aborted) return;
      last = Math.max(1, Math.ceil(result.total / result.pageSize));
      if (result.page > last && page > last) return refresh(last, savedKey);
      render(result);
    } catch (error) {
      if (signal.aborted || sessionSignal().aborted) return;
      message(status, errorMessage(error), true);
    }
    if (document.activeElement !== document.body || !(key || paging)) return;
    const edit = key && [...rows.querySelectorAll('button')].find(button => button.getAttribute(focusAttribute) === key);
    (edit || (paging && !table.hidden ? table : search)).focus({ preventScroll: true });
  }

  function filter(text: string) {
    query = search.value = text;
    return refresh(1);
  }

  byId(prefix + '-search-form', 'form').addEventListener('submit', event => {
    event.preventDefault();
    const text = search.value.trim();
    if ([...text].length > 255) {
      message(notice, 'Сократите запрос до 255 символов.', true);
      search.focus();
      return;
    }
    message(notice);
    void filter(text);
  });
  prev.addEventListener('click', () => { if (current > 1) void refresh(current - 1); });
  next.addEventListener('click', () => { if (current < last) void refresh(current + 1); });

  return { notice, refresh, filter, reset, cancel: () => request?.abort() };
}
