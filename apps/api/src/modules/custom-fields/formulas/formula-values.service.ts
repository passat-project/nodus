import { Inject, Injectable, Optional } from '@nestjs/common';
import type {
  CustomFieldDefinition,
  CustomFieldValue,
  CustomFieldValues,
  MoneyValue,
} from '@nodus/contracts';
import { customFieldValueSchemaOf, isDashOnlyMarker } from '@nodus/contracts';
import { textOf, type FormulaRecord, type FormulaValue } from '@nodus/formula-engine';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import {
  DICTIONARY_READER,
  type DictionaryItemRef,
  type DictionaryReader,
} from '../../dictionaries/ports/dictionary-reader.port.js';
import type { FieldDefinitionRow } from '../definitions/definition.mapper.js';
import type { FormulaRecordData } from '../ports/record-values.port.js';

/** Тип атрибута в объёме конвертации (номер, тип, справочник). */
type DefinitionLike = Pick<FieldDefinitionRow, 'id' | 'number' | 'type'> & {
  settings: unknown;
};

/** Кэш батчевой материализации: справочники и активность пользователей на операцию (PERF-02). */
export interface FormulaMaterializeCache {
  dictionaryItems?: Map<string, Promise<DictionaryItemRef[]>>;
  activeUsers?: Map<string, boolean>;
}

/**
 * Конвертация значений между хранилищем и языком формул (#632, Р2/Р13):
 * - в формулу: перечисления — КОД варианта («КЖ»), списки/сотрудники —
 *   массив кодов/ids, деньги — `{amount, currencyId}`, число/длительность —
 *   number, дата/время/текст — строка, bool — boolean;
 * - из формулы: обратная грамматика типа атрибута (код → id варианта),
 *   несовместимое значение не материализуется (null + type_mismatch).
 */
@Injectable()
export class FormulaValuesService {
  constructor(
    @Inject(DICTIONARY_READER) private readonly dictionaries: DictionaryReader,
    // Живость ссылок на сотрудников (A8-5): та же проверка, что у ручного
    // ввода. `@Optional` — юнит-контекст без DI проверяет только грамматику.
    @Optional() @Inject(USER_PROFILE_READER) private readonly users?: UserProfileReader,
  ) {}

  /** Варианты справочников для значений записей — одной пачкой (Р9). */
  async loadItems(
    records: readonly Pick<FormulaRecordData, 'values'>[],
    byId: ReadonlyMap<string, DefinitionLike>,
    tx?: TransactionClient,
    cache?: Map<string, DictionaryItemRef>,
  ): Promise<ReadonlyMap<string, DictionaryItemRef>> {
    const ids = new Set<string>();
    for (const record of records) {
      for (const [fieldId, raw] of Object.entries(record.values)) {
        const definition = byId.get(fieldId);
        if (!definition) continue;
        if (definition.type === 'enum') {
          if (typeof raw === 'string') ids.add(raw);
        } else if (definition.type === 'multienum' && Array.isArray(raw)) {
          for (const id of raw) if (typeof id === 'string') ids.add(id);
        }
      }
    }
    const target = cache ?? new Map<string, DictionaryItemRef>();
    for (const id of target.keys()) ids.delete(id);
    if (ids.size > 0) {
      const items = await this.dictionaries.itemRefs([...ids], tx);
      for (const item of items) target.set(item.id, item);
    }
    return target;
  }

  /** Запись-источник в языке формул: значения по номеру + системные поля. */
  toRecord(
    data: Pick<FormulaRecordData, 'values' | 'system'>,
    byNumber: ReadonlyMap<number, DefinitionLike>,
    items: ReadonlyMap<string, DictionaryItemRef>,
  ): FormulaRecord {
    const byId = new Map<string, DefinitionLike>();
    for (const definition of byNumber.values()) byId.set(definition.id, definition);
    const values = data.values;
    return {
      value: (number: number) => {
        const definition = byNumber.get(number);
        if (!definition) return undefined;
        const raw = values[definition.id];
        if (raw === undefined || raw === null) return undefined;
        return toFormulaValue(definition, raw, items);
      },
      system: (key: string) => data.system[key],
    };
  }

  /** Значение формулы → значение атрибута (грамматика типа, Р13). */
  async materialize(
    definition: Pick<CustomFieldDefinition, 'type' | 'settings'>,
    value: FormulaValue,
    tx?: TransactionClient,
    cache?: FormulaMaterializeCache,
  ): Promise<CustomFieldValue | null> {
    if (value === null) return null;
    switch (definition.type) {
      case 'enum':
        return this.dictionaryItemId(definition, String(value), tx, cache);
      case 'multienum': {
        const labels = Array.isArray(value) ? value : [String(value)];
        // Справочник читается ОДИН раз на значение (и кэшируется на всю страницу, PERF-02).
        const items = await this.dictionaryItems(definition, tx, cache);
        const ids = labels.map((label) => itemIdOf(items, String(label)));
        // Несовпавший код — значение целиком не материализуется (A8-2):
        // подмножество/пустой список в окне выглядели бы «заполненным» и
        // ломали сабмит (multiSchema.min(1)) на нетронутом поле.
        if (ids.some((id) => id === null)) return null;
        const unique = [...new Set(ids as string[])];
        if (unique.length === 0) return null;
        const parsed = customFieldValueSchemaOf(definition).safeParse(unique);
        return parsed.success ? (parsed.data as CustomFieldValue) : null;
      }
      case 'bool':
        // Грамматика bool: хранится только true (отсутствие = false).
        return value === true ? true : null;
      default: {
        // Текстовые поля принимают любой скаляр с автопревращением в строку
        // (как «&» в Excel, Р2): число/флаг/дата из формулы — текст, а не
        // вечная ошибка type_mismatch (грамматика типа — z.string()).
        const scalar =
          (definition.type === 'text' || definition.type === 'long_text') &&
          typeof value !== 'string'
            ? textOf(value)
            : value;
        // Расширяющие типы читают скаляр как массив (Р3, как `readCustomFieldValue`):
        // один сотрудник из формулы годится в «Сотрудники (несколько)».
        const candidate =
          definition.type === 'users' && typeof scalar === 'string' ? [scalar] : scalar;
        const parsed = customFieldValueSchemaOf(definition).safeParse(candidate);
        if (!parsed.success) return null;
        const typed = parsed.data as CustomFieldValue;
        // Ссылка на сотрудника живой быть обязана (A8-5): мёртвый id в
        // префилле окна — 422 на сабмите поля, которое человек не трогал.
        if (definition.type === 'user' || definition.type === 'users') {
          return (await this.activeUserValue(typed, tx, cache)) ? typed : null;
        }
        return typed;
      }
    }
  }

  /** Все ли сотрудники значения действующие — порт ручного ввода (#176) с кэшем на страницу (PERF-02). */
  private async activeUserValue(
    value: CustomFieldValue,
    tx?: TransactionClient,
    cache?: FormulaMaterializeCache,
  ): Promise<boolean> {
    if (!this.users) return true;
    const ids = [...new Set(Array.isArray(value) ? value.map(String) : [String(value)])];
    const activeCache = cache?.activeUsers;
    if (!activeCache) {
      const active = await this.users.filterActiveUserIds(ids, tx);
      return active.length === ids.length;
    }
    const missing = ids.filter((id) => !activeCache.has(id));
    if (missing.length > 0) {
      const activeSet = new Set(await this.users.filterActiveUserIds(missing, tx));
      for (const id of missing) activeCache.set(id, activeSet.has(id));
    }
    return ids.every((id) => activeCache.get(id) === true);
  }

  /** Вариант справочника по КОДУ (или подписи) — id для хранения (Р13).
   *  Архивный вариант не материализуется (A8-5): ручной ввод его тоже
   *  отвергает, иначе префилл окна даёт 422 на нетронутом поле. */
  private async dictionaryItemId(
    definition: Pick<CustomFieldDefinition, 'settings'>,
    label: string,
    tx?: TransactionClient,
    cache?: FormulaMaterializeCache,
  ): Promise<string | null> {
    const items = await this.dictionaryItems(definition, tx, cache);
    return itemIdOf(items, label);
  }

  /** Активные варианты справочника атрибута (кэшируются на время батча, PERF-02). */
  private async dictionaryItems(
    definition: Pick<CustomFieldDefinition, 'settings'>,
    tx?: TransactionClient,
    cache?: FormulaMaterializeCache,
  ): Promise<DictionaryItemRef[]> {
    const dictionaryId = definition.settings.dictionaryId;
    if (!dictionaryId) return [];
    const dictCache = cache?.dictionaryItems;
    if (dictCache) {
      let pending = dictCache.get(dictionaryId);
      if (!pending) {
        pending = this.dictionaries
          .itemsOf(dictionaryId, tx)
          .then((items) => items.filter((item) => item.isActive));
        dictCache.set(dictionaryId, pending);
      }
      return pending;
    }
    return (await this.dictionaries.itemsOf(dictionaryId, tx)).filter((item) => item.isActive);
  }
}

/** Вариант справочника по коду (или подписи) — id для хранения (Р13). */
function itemIdOf(items: readonly DictionaryItemRef[], label: string): string | null {
  const match =
    items.find((item) => item.code === label) ?? items.find((item) => item.name === label);
  return match?.id ?? null;
}

/** Значение атрибута в языке формул (#632): enum — код варианта, иначе подпись. */
export function toFormulaValue(
  definition: Pick<DefinitionLike, 'type'>,
  value: CustomFieldValue,
  items: ReadonlyMap<string, DictionaryItemRef>,
): FormulaValue {
  // Легаси-маркер пустоты в ЛЮБОМ строковом значении (в т.ч. text/long_text):
  // иначе он попадает в формулы и рисуется «кривым дефисом».
  if (typeof value === 'string' && isDashOnlyMarker(value)) return null;
  switch (definition.type) {
    case 'enum': {
      const item = items.get(String(value));
      const text = item ? (item.code ?? item.name) : String(value);
      return isDashOnlyMarker(text) ? null : text;
    }
    case 'multienum': {
      const ids = Array.isArray(value) ? value : [String(value)];
      return ids
        .map((id) => {
          const item = items.get(id);
          return item ? (item.code ?? item.name) : id;
        })
        .filter((id) => !isDashOnlyMarker(id));
    }
    case 'users': {
      // Сотрудники — массив id без словарной замены (A1-05): раньше массив
      // уходил в default и превращался в 'id1,id2'.
      const ids = Array.isArray(value) ? value : [String(value)];
      return ids.filter((id) => !isDashOnlyMarker(id));
    }
    case 'money':
      return value as MoneyValue;
    case 'bool':
      return Boolean(value);
    case 'number':
    case 'duration':
      return typeof value === 'number' ? value : Number(value);
    default: {
      const text = String(value);
      return isDashOnlyMarker(text) ? null : text;
    }
  }
}

/** Значения записи (JSONB) без конвертации — для сравнения «было/стало». */
export function sameFormulaValue(
  left: CustomFieldValue | null | undefined,
  right: CustomFieldValue | null | undefined,
): boolean {
  return stableValue(left ?? null) === stableValue(right ?? null);
}

/** Стабильная строка значения: ключи объектов сортируются (PG jsonb не
 *  хранит порядок ключей), порядок массива значим (multienum). */
function stableValue(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (Array.isArray(value)) return `[${value.map((item) => stableValue(item)).join(',')}]`;
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a.localeCompare(b),
    );
    return `{${entries.map(([key, item]) => `${key}:${stableValue(item)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** Пустая карта значений (запись без атрибутов). */
export const EMPTY_VALUES: CustomFieldValues = {};
