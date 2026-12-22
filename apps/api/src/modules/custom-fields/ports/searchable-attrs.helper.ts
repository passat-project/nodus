import {
  isDashOnlyMarker,
  isMultipleCustomField,
  type CustomFieldDefinition,
  type CustomFieldType,
  type CustomFieldValue,
  type CustomFieldValues,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type {
  DictionaryItemRef,
  DictionaryReader,
} from '../../dictionaries/ports/dictionary-reader.port.js';
import type {
  SearchableCustomAttr,
  SearchableCustomAttrsResult,
} from './custom-field-registry.port.js';

/**
 * Белый список типов кастомных атрибутов, безопасных для поисковой индексации (#1395).
 * Ссылочные типы (`project`, `task`, `letter`, `node`, `user`, `users`, `department`,
 * `counterparty`, `registry_row`) и длинный текст / даты / флаги строго исключены:
 * их значения либо создают риск утечки имён скрытых сущностей, либо зашумляют FTS.
 */
export const SEARCHABLE_CUSTOM_FIELD_TYPES: ReadonlySet<CustomFieldType> = new Set<CustomFieldType>(
  ['text', 'counter', 'number', 'money', 'link', 'enum'],
);

/** Максимум пар `{ label, value }`, сохраняемых в `search_documents.payload.attrs` на одну сущность. */
export const MAX_SEARCHABLE_ATTRS_PER_ENTITY = 12;

/** Максимальная длина значения одного атрибута в `payload.attrs` (компактность бейджа в UI). */
export const MAX_SEARCHABLE_ATTR_VALUE_CHARS = 80;

/** Максимальная длина строки `keywords`, собранной из кастомных атрибутов. */
export const MAX_SEARCHABLE_ATTRS_KEYWORDS_CHARS = 500;

/** Обрезает строку до `max` символов с сохранением чистоты пробелов. */
function clipText(raw: string, max: number): string {
  const clean = raw.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

/** Приводит JSONB-поле сущности к безопасному словарю `CustomFieldValues`. */
export function asCustomFieldValues(raw: unknown): CustomFieldValues {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return raw as CustomFieldValues;
}

/** Собирает все UUID элементов справочников (`enum`, `multienum`, валюта `money`) для одного батч-запроса. */
function collectDictionaryItemIds(
  defById: ReadonlyMap<string, CustomFieldDefinition>,
  valuesList: readonly CustomFieldValues[],
): string[] {
  const ids = new Set<string>();
  for (const values of valuesList) {
    for (const [fieldId, value] of Object.entries(values)) {
      const def = defById.get(fieldId);
      if (!def || def.isCompany || !SEARCHABLE_CUSTOM_FIELD_TYPES.has(def.type)) continue;
      if (def.type === 'enum') {
        if (typeof value === 'string' && value.length > 0) {
          ids.add(value);
        } else if (Array.isArray(value)) {
          for (const item of value) {
            if (typeof item === 'string' && item.length > 0) ids.add(item);
          }
        }
      } else if (
        def.type === 'money' &&
        typeof value === 'object' &&
        value !== null &&
        !Array.isArray(value) &&
        typeof value.currencyId === 'string' &&
        value.currencyId.length > 0
      ) {
        ids.add(value.currencyId);
      }
    }
  }
  return [...ids];
}

/** Форматирует одно безопасное значение атрибута в отображаемую строку и фрагмент для `keywords`. */
function formatSafeValue(
  def: CustomFieldDefinition,
  value: CustomFieldValue,
  itemById: ReadonlyMap<string, DictionaryItemRef>,
): { display: string; keywordParts: string[] } | null {
  if (isDashOnlyMarker(value)) return null;

  switch (def.type) {
    case 'text':
    case 'counter':
    case 'link': {
      if (typeof value !== 'string') return null;
      const trimmed = value.replace(/\s+/g, ' ').trim();
      if (trimmed.length === 0) return null;
      return {
        display: clipText(trimmed, MAX_SEARCHABLE_ATTR_VALUE_CHARS),
        keywordParts: [trimmed],
      };
    }
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return null;
      const text = String(value);
      return { display: text, keywordParts: [text] };
    }
    case 'money': {
      if (
        typeof value !== 'object' ||
        value === null ||
        Array.isArray(value) ||
        typeof value.amount !== 'number' ||
        !Number.isFinite(value.amount)
      ) {
        return null;
      }
      const currencyItem = itemById.get(value.currencyId);
      const currency = currencyItem?.code ?? currencyItem?.name ?? '';
      const amountStr = String(value.amount);
      const display = currency ? `${amountStr} ${currency}` : amountStr;
      return {
        display: clipText(display, MAX_SEARCHABLE_ATTR_VALUE_CHARS),
        keywordParts: currency ? [amountStr, currency] : [amountStr],
      };
    }
    case 'enum': {
      if (Array.isArray(value) || isMultipleCustomField(def)) {
        const list = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
        const names: string[] = [];
        const keywordParts: string[] = [];
        for (const id of list) {
          if (typeof id !== 'string') continue;
          const item = itemById.get(id);
          if (!item) continue;
          const name = item.name.trim();
          if (!name) continue;
          names.push(name);
          keywordParts.push(name);
          if (item.code && item.code !== name) keywordParts.push(item.code);
        }
        if (names.length === 0) return null;
        return {
          display: clipText(names.join(', '), MAX_SEARCHABLE_ATTR_VALUE_CHARS),
          keywordParts,
        };
      }
      if (typeof value !== 'string') return null;
      const item = itemById.get(value);
      if (!item) return null;
      const name = item.name.trim();
      if (!name) return null;
      const keywordParts = item.code && item.code !== name ? [name, item.code] : [name];
      return { display: clipText(name, MAX_SEARCHABLE_ATTR_VALUE_CHARS), keywordParts };
    }
    default:
      return null;
  }
}

/**
 * Чистая функция извлечения безопасных поисковых атрибутов по предзагруженным определениям
 * и справочникам (#1395). Возвращает массив той же длины и в том же порядке, что `valuesList`.
 */
export function buildSearchableAttrsFromDefinitions(
  definitions: readonly CustomFieldDefinition[],
  valuesList: readonly CustomFieldValues[],
  itemById: ReadonlyMap<string, DictionaryItemRef>,
): SearchableCustomAttrsResult[] {
  const defById = new Map<string, CustomFieldDefinition>(definitions.map((d) => [d.id, d]));

  return valuesList.map((values) => {
    const attrs: SearchableCustomAttr[] = [];
    const seenTokens = new Set<string>();
    const keywordTokens: string[] = [];

    for (const [fieldId, value] of Object.entries(values)) {
      const def = defById.get(fieldId);
      if (!def || def.isCompany || !SEARCHABLE_CUSTOM_FIELD_TYPES.has(def.type)) continue;
      const formatted = formatSafeValue(def, value, itemById);
      if (!formatted) continue;

      if (attrs.length < MAX_SEARCHABLE_ATTRS_PER_ENTITY) {
        attrs.push({
          label: clipText(def.name, 60),
          value: formatted.display,
        });
      }
      for (const part of formatted.keywordParts) {
        const normalized = part.replace(/\s+/g, ' ').trim();
        if (!normalized) continue;
        const key = normalized.toLowerCase();
        if (seenTokens.has(key)) continue;
        seenTokens.add(key);
        keywordTokens.push(normalized);
      }
    }

    const joined = keywordTokens.join(' ');
    const keywords =
      joined.length > MAX_SEARCHABLE_ATTRS_KEYWORDS_CHARS
        ? joined.slice(0, MAX_SEARCHABLE_ATTRS_KEYWORDS_CHARS).trimEnd()
        : joined;
    return { keywords, attrs };
  });
}

/**
 * Батч-извлечение безопасных кастомных атрибутов с резолвом `enum`/`multienum`/валют
 * через порт `DICTIONARY_READER.itemRefs` (I3 — без прямого чтения чужих таблиц, #1395).
 */
export async function extractSearchableAttrsBatch(
  definitions: readonly CustomFieldDefinition[],
  valuesList: readonly CustomFieldValues[],
  dictionaryReader: DictionaryReader | undefined,
  tx?: TransactionClient,
): Promise<SearchableCustomAttrsResult[]> {
  if (valuesList.length === 0) return [];
  const defById = new Map<string, CustomFieldDefinition>(definitions.map((d) => [d.id, d]));
  const itemIds = collectDictionaryItemIds(defById, valuesList);
  const items =
    itemIds.length > 0 && dictionaryReader ? await dictionaryReader.itemRefs(itemIds, tx) : [];
  const itemById = new Map<string, DictionaryItemRef>(items.map((item) => [item.id, item]));
  return buildSearchableAttrsFromDefinitions(definitions, valuesList, itemById);
}
