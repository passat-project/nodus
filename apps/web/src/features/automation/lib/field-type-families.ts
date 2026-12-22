import { isMultipleCapableType, type CustomFieldType } from '@nodus/contracts';

/**
 * Семейства типов полей (#431, Р1; ссылки на записи — #631 Р5; унификация
 * множественности через `settings.multiple` — #1748): 19 базовых типов →
 * 18 плиток «Нового поля».
 * Модификатор `multiline` (text → long_text) — одностороннее расширение типа.
 * Модификатор `multiple` (`settings.multiple`) доступен всем 9 списковым и
 * ссылочным типам и может сужаться обратно, если нет записей с >1 значением.
 */
export const FIELD_FAMILIES = [
  'text',
  'number',
  'money',
  'date',
  'datetime',
  'duration',
  'bool',
  'list',
  'employee',
  'department',
  'project',
  'counterparty',
  'task',
  'letter',
  'node',
  'registry_row',
  'link',
  'counter',
] as const;

export type FieldFamily = (typeof FIELD_FAMILIES)[number];

/** Базовый тип семейства (создание поля и возврат к простому виду). */
const BASE_TYPE: Record<FieldFamily, CustomFieldType> = {
  text: 'text',
  number: 'number',
  money: 'money',
  date: 'date',
  datetime: 'datetime',
  duration: 'duration',
  bool: 'bool',
  list: 'enum',
  employee: 'user',
  department: 'department',
  project: 'project',
  counterparty: 'counterparty',
  task: 'task',
  letter: 'letter',
  node: 'node',
  registry_row: 'registry_row',
  link: 'link',
  counter: 'counter',
};

/** Семейство базового типа атрибута (для плитки и редактора). */
export function familyOf(type: CustomFieldType): FieldFamily {
  switch (type) {
    case 'text':
    case 'long_text':
      return 'text';
    case 'enum':
      return 'list';
    case 'user':
      return 'employee';
    default:
      return type;
  }
}

/** Базовый `CustomFieldType` для семейства. */
export function baseTypeOf(family: FieldFamily): CustomFieldType {
  return BASE_TYPE[family];
}

/** Модификатор уровня типа: только многострочность (`long_text`); множественность
 *  хранится в `settings.multiple` (#1748). */
export function modifierOf(type: CustomFieldType): 'multiline' | null {
  if (type === 'long_text') return 'multiline';
  return null;
}

/** Тип с включённым модификатором семейства (`multiline` меняет `text` → `long_text`,
 *  `multiple` не меняет базовый `CustomFieldType` — хранится в `settings.multiple`). */
export function typeWithModifier(
  family: FieldFamily,
  modifier: 'multiline' | 'multiple',
): CustomFieldType {
  if (modifier === 'multiline' && family === 'text') return 'long_text';
  return baseTypeOf(family);
}

/** Какой модификатор поддерживает семейство (для переключателя в редакторе). */
export function familyModifier(family: FieldFamily): 'multiline' | 'multiple' | null {
  if (family === 'text') return 'multiline';
  if (isMultipleCapableType(BASE_TYPE[family])) return 'multiple';
  return null;
}
