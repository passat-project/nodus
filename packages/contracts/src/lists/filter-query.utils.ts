import type { MoneyValue } from '../custom-fields/custom-field-values.js';
import type {
  ActorToken,
  FilterGroup,
  FilterRule,
  FilterSubGroup,
} from './filter-query.schemas.js';

/**
 * Утилиты AST-дерева фильтрации (#1319): вычисление ключей токенов,
 * подсчёт правил-листьев, нормализация дерева и проверка UTF-8 размера.
 */

/** Канонический строковый ключ токена субъекта для карт разворота на сервере и клиенте. */
export function actorTokenKey(token: ActorToken): string {
  switch (token.kind) {
    case 'me':
      return 'me';
    case 'user':
      return `user:${token.id}`;
    case 'department':
      return `dept:${token.id}:${token.includeSubdepartments ? '1' : '0'}`;
    case 'department_head':
      return `head:${token.id}`;
    case 'role':
      return `role:${token.id}`;
  }
}

/** Проверка, является ли значение денежным объектом `MoneyValue`. */
export function isMoneyValue(value: unknown): value is MoneyValue {
  return (
    typeof value === 'object' &&
    value !== null &&
    'amount' in value &&
    'currencyId' in value &&
    typeof (value as { amount: unknown }).amount === 'number' &&
    typeof (value as { currencyId: unknown }).currencyId === 'string'
  );
}

/** Подсчитывает общее число правил-листьев в корневом дереве фильтрации. */
export function countFilterRules(group: {
  items: ReadonlyArray<FilterRule | FilterSubGroup>;
}): number {
  let total = 0;
  for (const item of group.items) {
    total += item.kind === 'rule' ? 1 : item.items.length;
  }
  return total;
}

/** Измеряет размер строки в UTF-8 байтах (корректно для кириллицы). */
export function utf8ByteLength(raw: string): number {
  return new TextEncoder().encode(raw).byteLength;
}

/** Нормализует дерево фильтрации: убирает пустые вложенные группы; возвращает `null` для пустого корня. */
export function normalizeFilterTree(tree: FilterGroup | null | undefined): FilterGroup | null {
  if (!tree) return null;
  const items: Array<FilterRule | FilterSubGroup> = [];
  for (const item of tree.items) {
    if (item.kind === 'rule') {
      items.push(item);
    } else if (item.items.length > 0) {
      items.push(item);
    }
  }
  if (items.length === 0) return null;
  return { kind: 'group', logic: tree.logic, items };
}
