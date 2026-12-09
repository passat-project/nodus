import { describe, expect, it } from 'vitest';

import { splitBalancedTwoLines } from './structure-head-lines.js';

/**
 * Разбиение ФИО/должности на две строки (#1287): фамилия первой, 3+ слов —
 * по ширине, одно слово — вторая строка пустая.
 */
describe('splitBalancedTwoLines (#1287)', () => {
  it('два слова — по одному в строке: фамилия первой', () => {
    expect(splitBalancedTwoLines('Клемантович Денис')).toEqual({
      first: 'Клемантович',
      second: 'Денис',
    });
  });

  it('одно слово — вторая строка пустая', () => {
    expect(splitBalancedTwoLines('BIM')).toEqual({ first: 'BIM', second: '' });
  });

  it('три слова — две максимально ровные по ширине части', () => {
    expect(splitBalancedTwoLines('Иванов Иван Иванович', { firstLineReserve: 8 })).toEqual({
      first: 'Иванов',
      second: 'Иван Иванович',
    });
  });

  it('длинное ФИО — первая строка с фамилией', () => {
    expect(splitBalancedTwoLines('Длиннофамильный Демонстрационный Иванович')).toEqual({
      first: 'Длиннофамильный',
      second: 'Демонстрационный Иванович',
    });
  });

  it('должность — четыре слова делятся пополам', () => {
    expect(splitBalancedTwoLines('Первый заместитель директора-главный инженер')).toEqual({
      first: 'Первый заместитель',
      second: 'директора-главный инженер',
    });
  });

  it('фолбэк «Руководитель не назначен» — «Руководитель» / «не назначен»', () => {
    expect(splitBalancedTwoLines('Руководитель не назначен', { firstLineReserve: 8 })).toEqual({
      first: 'Руководитель',
      second: 'не назначен',
    });
  });

  it('лишние пробелы нормализуются', () => {
    expect(splitBalancedTwoLines('  Иванов   Иван  ')).toEqual({
      first: 'Иванов',
      second: 'Иван',
    });
  });
});
