import { describe, expect, it } from 'vitest';
import type { ActorToken, LetterListItem } from '@nodus/contracts';

import {
  LETTER_DEFAULT_VISIBLE_FIELDS,
  LETTER_EXCLUDE_FROM_SERVER_TREE,
  LETTER_PRESET_LABELS,
  letterBuiltinPresets,
  letterSearchText,
  matchLetterDay,
  matchLetterNumber,
  matchLetterPerson,
  matchLetterSelect,
  matchLetterText,
} from './letter-filter-matchers.js';

/** Создаёт минимальный элемент списка писем для проверки поисковой строки. */
function makeLetter(patch: Partial<LetterListItem> = {}): LetterListItem {
  return {
    id: 'l-1',
    regNumber: 'Вх-2026/10',
    subject: 'Согласование фасада',
    theirNumber: 'Исх-99',
    counterparty: { id: 'cp-1', name: 'ООО «Заказчик»' },
    ...patch,
  } as unknown as LetterListItem;
}

describe('letter-filter-matchers: константы и поиск по тексту', () => {
  it('letterSearchText собирает непустые реквизиты письма в единую строку', () => {
    expect(letterSearchText(makeLetter())).toBe(
      'Вх-2026/10 Согласование фасада Исх-99 ООО «Заказчик»',
    );
    expect(
      letterSearchText(makeLetter({ regNumber: null, theirNumber: null, counterparty: null })),
    ).toBe('Согласование фасада');
  });

  it('экспортирует поля по умолчанию, клиентские исключения и пресеты', () => {
    expect(LETTER_DEFAULT_VISIBLE_FIELDS).toHaveLength(5);
    expect(LETTER_EXCLUDE_FROM_SERVER_TREE.has('preset')).toBe(true);
    expect(letterBuiltinPresets.map((p) => p.id)).toEqual(['mine', 'overdue']);
    expect(LETTER_PRESET_LABELS.action_required).toBeTruthy();
  });
});

describe('matchLetterSelect: селект и ссылочные поля', () => {
  it('без значения всегда true; плоская строка сверяет id и имя', () => {
    expect(matchLetterSelect(null, undefined)).toBe(true);
    expect(matchLetterSelect('st-1', 'st-1')).toBe(true);
    expect(matchLetterSelect('st-1', 'Новая', 'Новая')).toBe(true);
    expect(matchLetterSelect('st-1', 'Другая', 'Новая')).toBe(false);
  });

  it('поддерживает empty, not_empty, eq, ne, in и not_in', () => {
    expect(matchLetterSelect(null, { __cond: true, op: 'empty' })).toBe(true);
    expect(matchLetterSelect('st-1', { __cond: true, op: 'empty' })).toBe(false);
    expect(matchLetterSelect('st-1', { __cond: true, op: 'not_empty' })).toBe(true);
    expect(matchLetterSelect(undefined, { __cond: true, op: 'not_empty' })).toBe(false);

    expect(matchLetterSelect('st-1', { __cond: true, op: 'eq', value: 'st-1' })).toBe(true);
    expect(
      matchLetterSelect('st-1', { __cond: true, op: 'eq', value: 'В работе' }, 'В работе'),
    ).toBe(true);
    expect(matchLetterSelect('st-1', { __cond: true, op: 'ne', value: 'st-1' })).toBe(false);
    expect(matchLetterSelect('st-1', { __cond: true, op: 'ne', value: 'st-2' })).toBe(true);
    expect(matchLetterSelect('st-1', { __cond: true, op: 'eq', value: 123 })).toBe(false);

    expect(matchLetterSelect('st-2', { __cond: true, op: 'in', value: ['st-1', 'st-2'] })).toBe(
      true,
    );
    expect(matchLetterSelect(null, { __cond: true, op: 'in', value: ['st-1'] })).toBe(false);
    expect(matchLetterSelect('st-3', { __cond: true, op: 'not_in', value: ['st-1', 'st-2'] })).toBe(
      true,
    );
    expect(matchLetterSelect('st-1', { __cond: true, op: 'not_in', value: ['st-1', 'st-2'] })).toBe(
      false,
    );
  });
});

describe('matchLetterPerson: сотрудники и ActorToken', () => {
  const U1 = '00000000-0000-4000-8000-000000000001';
  const U2 = '00000000-0000-4000-8000-000000000002';
  const U3 = '00000000-0000-4000-8000-000000000003';
  const D1 = '00000000-0000-4000-8000-000000000010';
  const meToken: ActorToken = { kind: 'me' };
  const userToken: ActorToken = { kind: 'user', id: U2 };
  const deptToken: ActorToken = { kind: 'department', id: D1, includeSubdepartments: false };

  it('обрабатывает undefined и плоские значения (включая me)', () => {
    expect(matchLetterPerson(null, undefined)).toBe(true);
    expect(matchLetterPerson(U1, 'me', U1)).toBe(true);
    expect(matchLetterPerson(U2, 'me', U1)).toBe(false);
    expect(matchLetterPerson(U2, U2)).toBe(true);
  });

  it('поддерживает empty, not_empty, ActorToken[] и операторы ne / not_in', () => {
    expect(matchLetterPerson(null, { __cond: true, op: 'empty' })).toBe(true);
    expect(matchLetterPerson(U1, { __cond: true, op: 'empty' })).toBe(false);
    expect(matchLetterPerson(U1, { __cond: true, op: 'not_empty' })).toBe(true);

    expect(matchLetterPerson(U1, { __cond: true, op: 'in', value: [meToken] }, U1)).toBe(true);
    expect(matchLetterPerson(U2, { __cond: true, op: 'in', value: [userToken] })).toBe(true);
    expect(matchLetterPerson(U1, { __cond: true, op: 'in', value: [deptToken] })).toBe(false);
    expect(matchLetterPerson(U1, { __cond: true, op: 'eq', value: U1 })).toBe(true);
    expect(matchLetterPerson(U1, { __cond: true, op: 'ne', value: U1 })).toBe(false);
    expect(matchLetterPerson(U3, { __cond: true, op: 'not_in', value: [userToken] })).toBe(true);
    expect(matchLetterPerson(U1, { __cond: true, op: 'in' })).toBe(false);
  });
});

describe('matchLetterDay: даты формата YYYY-MM-DD', () => {
  it('обрабатывает плоские диапазоны и невалидные значения', () => {
    expect(matchLetterDay(null, undefined)).toBe(true);
    expect(matchLetterDay(null, '2026-05-01')).toBe(true);
    expect(matchLetterDay(null, { from: '2026-05-01' })).toBe(false);
    expect(matchLetterDay('2026-05-10', { from: '2026-05-01', to: '2026-05-20' })).toBe(true);
    expect(matchLetterDay('2026-04-30', { from: '2026-05-01', to: '2026-05-20' })).toBe(false);
    expect(matchLetterDay('2026-05-25', { from: '2026-05-01', to: '2026-05-20' })).toBe(false);
  });

  it('поддерживает empty, not_empty, between и прочие операторы', () => {
    expect(matchLetterDay(null, { __cond: true, op: 'empty' })).toBe(true);
    expect(matchLetterDay('2026-05-10', { __cond: true, op: 'empty' })).toBe(false);
    expect(matchLetterDay('2026-05-10', { __cond: true, op: 'not_empty' })).toBe(true);
    expect(
      matchLetterDay(null, { __cond: true, op: 'between', value: { from: '2026-05-01' } }),
    ).toBe(false);
    expect(
      matchLetterDay('2026-05-10', {
        __cond: true,
        op: 'between',
        value: { from: '2026-05-01', to: '2026-05-10' },
      }),
    ).toBe(true);
    // Операторы вне between/empty/not_empty пропускаются клиентским матчером.
    expect(matchLetterDay('2026-05-10', { __cond: true, op: 'gt', value: '2026-05-01' })).toBe(
      true,
    );
  });
});

describe('matchLetterText: текстовый поиск', () => {
  it('игнорирует регистр в плоской строке и не-строковых значениях', () => {
    expect(matchLetterText(null, undefined)).toBe(true);
    expect(matchLetterText('Письмо о сроках', 'СРОК')).toBe(true);
    expect(matchLetterText(null, 'срок')).toBe(false);
    expect(matchLetterText('Текст', { from: 'a' })).toBe(true);
  });

  it('поддерживает empty, not_empty, eq, ne, contains и not_contains', () => {
    expect(matchLetterText('', { __cond: true, op: 'empty' })).toBe(true);
    expect(matchLetterText('А', { __cond: true, op: 'empty' })).toBe(false);
    expect(matchLetterText('А', { __cond: true, op: 'not_empty' })).toBe(true);

    expect(matchLetterText('Договор', { __cond: true, op: 'eq', value: 'договор' })).toBe(true);
    expect(matchLetterText('Договор 1', { __cond: true, op: 'eq', value: 'договор' })).toBe(false);
    expect(matchLetterText('Договор 1', { __cond: true, op: 'ne', value: 'договор' })).toBe(true);
    expect(matchLetterText('Договор 1', { __cond: true, op: 'contains', value: 'ГОВОР' })).toBe(
      true,
    );
    expect(matchLetterText('Договор 1', { __cond: true, op: 'not_contains', value: 'счёт' })).toBe(
      true,
    );
    expect(
      matchLetterText('Договор 1', { __cond: true, op: 'not_contains', value: 'договор' }),
    ).toBe(false);
    expect(matchLetterText('Договор', { __cond: true, op: 'contains', value: 42 })).toBe(true);
  });
});

describe('matchLetterNumber: числовые диапазоны', () => {
  it('обрабатывает плоские диапазоны, граничные значения и null', () => {
    expect(matchLetterNumber(null, undefined)).toBe(true);
    expect(matchLetterNumber(null, '10')).toBe(true);
    expect(matchLetterNumber(undefined, { from: 1 })).toBe(false);
    expect(matchLetterNumber(5, { from: 1, to: 10 })).toBe(true);
    expect(matchLetterNumber(0, { from: 1, to: 10 })).toBe(false);
    expect(matchLetterNumber(11, { from: 1, to: 10 })).toBe(false);
  });

  it('поддерживает empty, not_empty, between и пропуск иных операторов', () => {
    expect(matchLetterNumber(null, { __cond: true, op: 'empty' })).toBe(true);
    expect(matchLetterNumber(0, { __cond: true, op: 'empty' })).toBe(false);
    expect(matchLetterNumber(0, { __cond: true, op: 'not_empty' })).toBe(true);
    expect(
      matchLetterNumber(null, { __cond: true, op: 'between', value: { from: 0, to: 10 } }),
    ).toBe(false);
    expect(matchLetterNumber(10, { __cond: true, op: 'between', value: { from: 0, to: 10 } })).toBe(
      true,
    );
    expect(matchLetterNumber(5, { __cond: true, op: 'gte', value: 3 })).toBe(true);
    expect(matchLetterNumber(5, { __cond: true, op: 'lte', value: 10 })).toBe(true);
  });
});
