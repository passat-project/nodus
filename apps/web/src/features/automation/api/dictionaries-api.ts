import { useMutation, useQueryClient } from '@tanstack/react-query';
import type {
  CreateDictionaryBody,
  CreateDictionaryItemBody,
  Dictionary,
  DictionaryItem,
  ReorderDictionaryItemsBody,
  UpdateDictionaryItemBody,
} from '@nodus/contracts';

import { api } from '../../../shared/api-client.js';
import { dictionariesKeys } from '../../../shared/dictionaries/keys.js';
import { fetchDictionaryItems } from '../../../shared/dictionaries/queries.js';
import { DRAFT_PREFIX, type OptionDraft } from '../lib/field-draft.js';

/** Минимальная запись справочников (#431, Р10): варианты списков живут
 *  данными (I15), веб композирует API двух модулей, как «Автоматизация». */
export function invalidateDictionaries(queryClient: ReturnType<typeof useQueryClient>): void {
  void queryClient.invalidateQueries({ queryKey: dictionariesKeys.all });
}

/** Правка варианта (имя/цвет) — общий вызов для черновика и цвета. */
export function updateDictionaryItem(
  code: string,
  itemId: string,
  body: UpdateDictionaryItemBody,
): Promise<DictionaryItem> {
  return api<DictionaryItem>(`/dictionaries/${encodeURIComponent(code)}/items/${itemId}`, {
    method: 'PATCH',
    body,
  });
}

/** Новый справочник с вариантами — для атрибута-списка при создании. */
export function useCreateDictionary() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateDictionaryBody) =>
      api<Dictionary>('/dictionaries', { method: 'POST', body }),
    onSuccess: () => invalidateDictionaries(queryClient),
  });
}

/**
 * Применить черновик вариантов к справочнику: удалить → переименовать (в два
 * прохода при коллизиях/свопе имён A↔B) → добавить → упорядочить.
 * Последовательно (уникальность имени проверяет сервер на каждом шаге:
 * удалённое имя можно занять новым вариантом). Возвращает отображение
 * временных id в серверные — для умолчания.
 */
export async function commitOptionDrafts(
  code: string,
  original: readonly DictionaryItem[],
  drafts: readonly OptionDraft[],
): Promise<Map<string, string>> {
  const base = `/dictionaries/${encodeURIComponent(code)}/items`;
  const kept = new Set(drafts.map((draft) => draft.id));
  for (const item of original) {
    if (!kept.has(item.id)) await api<void>(`${base}/${item.id}`, { method: 'DELETE' });
  }
  const byId = new Map(original.map((item) => [item.id, item]));
  const nameKey = (value: string) => value.trim().toLowerCase();
  const occupied = new Map<string, string>();
  for (const item of original) {
    if (kept.has(item.id)) occupied.set(nameKey(item.name), item.id);
  }
  // Проход 1: освобождаем занятые имена при свопе или цепочке переименований
  // (A↔B, A→B→C) через временное уникальное имя, чтобы сервер не вернул 409.
  const staged = new Set<string>();
  for (const draft of drafts) {
    const item = byId.get(draft.id);
    if (!item || item.name === draft.name) continue;
    const targetKey = nameKey(draft.name);
    const blockerId = occupied.get(targetKey);
    if (blockerId && blockerId !== item.id) {
      const tempName = `__tmp_${crypto.randomUUID().slice(0, 8)}`;
      await updateDictionaryItem(code, blockerId, { name: tempName });
      occupied.delete(targetKey);
      occupied.set(nameKey(tempName), blockerId);
      staged.add(blockerId);
    }
  }
  // Проход 2: применяем целевые имена и цвета (только изменённые ключи).
  for (const draft of drafts) {
    const item = byId.get(draft.id);
    if (!item) continue;
    const body: UpdateDictionaryItemBody = {};
    if (staged.has(item.id) || item.name !== draft.name) body.name = draft.name;
    if ((item.color ?? null) !== (draft.color ?? null)) body.color = draft.color ?? null;
    if (Object.keys(body).length > 0) {
      await updateDictionaryItem(code, item.id, body);
    }
  }
  const ids = new Map<string, string>();
  for (const draft of drafts) {
    if (!draft.id.startsWith(DRAFT_PREFIX)) continue;
    const created = await api<DictionaryItem>(base, {
      method: 'POST',
      body: { name: draft.name } satisfies CreateDictionaryItemBody,
    });
    // Цвет нового варианта: POST его не принимает (контракт #431), поэтому
    // досылаем PATCH сразу после создания (#646).
    if (draft.color) {
      await updateDictionaryItem(code, created.id, { color: draft.color });
    }
    ids.set(draft.id, created.id);
  }
  const order = drafts.map((draft) => ids.get(draft.id) ?? draft.id);
  const originalOrder = original.filter((item) => kept.has(item.id)).map((item) => item.id);
  if (order.length > 0 && order.join() !== originalOrder.join()) {
    await api<void>(`${base}/order`, {
      method: 'PUT',
      body: { ids: order } satisfies ReorderDictionaryItemsBody,
    });
  }
  return ids;
}

/** Синхронизирует варианты черновика и эталонный список справочника созданными
 *  серверными ID сразу после `commitOptionDrafts` (до PATCH определения). */
export function syncCommittedOptions(
  dictionaryId: string,
  options: readonly OptionDraft[],
  defaultOptionIds: readonly string[],
  ids: ReadonlyMap<string, string>,
): {
  options: OptionDraft[];
  defaultOptionIds: string[];
  items: DictionaryItem[];
} {
  const syncedOptions = options.map((option) => ({
    ...option,
    id: ids.get(option.id) ?? option.id,
  }));
  const kept = new Set(syncedOptions.map((option) => option.id));
  const syncedDefaults = defaultOptionIds
    .map((id) => ids.get(id) ?? id)
    .filter((id) => kept.has(id));
  const items: DictionaryItem[] = syncedOptions.map((option, sortOrder) => ({
    id: option.id,
    dictionaryId,
    parentId: null,
    code: null,
    name: option.name,
    color: option.color,
    sortOrder,
    isActive: true,
  }));
  return { options: syncedOptions, defaultOptionIds: syncedDefaults, items };
}

/** Создаёт справочник нового списка, загружает его серверные элементы и
 *  применяет выбранные цвета вариантов (POST справочника принимает только имена). */
export async function createListDictionary(
  createDictionary: (body: CreateDictionaryBody) => Promise<Dictionary>,
  name: string,
  options: readonly OptionDraft[],
): Promise<{ dictionaryId: string; ids: Map<string, string> }> {
  const dictionary = await createDictionary({
    name: name.trim(),
    items: options.map((option) => option.name.trim()),
  });
  const created = await fetchDictionaryItems(dictionary.code);
  const ids = new Map(options.map((option, index) => [option.id, created[index]?.id ?? '']));
  for (const [index, option] of options.entries()) {
    const item = created[index];
    if (item && option.color) {
      await updateDictionaryItem(dictionary.code, item.id, { color: option.color });
    }
  }
  return { dictionaryId: dictionary.id, ids };
}
