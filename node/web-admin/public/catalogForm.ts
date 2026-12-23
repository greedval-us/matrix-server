import { element } from './presentation.ts';

export const catalogFields = ['name', 'info', 'relevance_date', 'country', 'type', 'trust'];
export type Changes = Record<string, string | null>;
export interface Draft {
  id: string | undefined;
  create: boolean;
  values: Record<string, string>;
  metadata?: Changes;
  importId?: string | undefined;
}

function isCatalogInput(value: unknown): value is { value: string; focus(): void } {
  return value !== null && typeof value === 'object'
    && 'value' in value && typeof value.value === 'string'
    && 'focus' in value && typeof value.focus === 'function';
}

export function catalogInput(form: HTMLFormElement, name: string) {
  const input = form.elements.namedItem(name);
  if (!isCatalogInput(input)) {
    throw new Error('Missing catalog field ' + name);
  }
  return input;
}

export function renderCatalogTypeOptions(catalogTypeSelect: HTMLSelectElement, types: string[], current?: string | null) {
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

export function catalogChanges(draft: Draft, read: (field: string) => string) {
  const changes: Changes = {};
  const fields = draft.create ? [...catalogFields, 'access_level'] : catalogFields;
  for (const field of fields) {
    const raw = read(field);
    const value = draft.create ? raw.trim() : raw;
    if (draft.create && field === 'name' && !value) return { field, error: 'Введите название базы.' };
    if (draft.create ? !value : value === draft.values[field]) continue;
    if (field === 'info') {
      if (new TextEncoder().encode(value).length > 65_535) {
        return { field, error: 'Описание должно занимать не более 65 535 байт.' };
      }
    } else if ([...value].length > 255) return { field, error: 'Сократите значение поля до 255 символов.' };
    changes[field] = value === '' ? null : value;
  }
  return { changes };
}
