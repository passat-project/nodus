import { describe, expect, it } from 'vitest';

import { findMatchedAttr } from './search-hit.mapper.js';

describe('findMatchedAttr (#1395)', () => {
  const row = {
    title: 'Корпус А · Главный вход',
    payload: {
      attrs: [
        { label: 'Шифр', value: '2053-АР-01' },
        { label: 'Раздел', value: 'Конструктивные решения' },
      ],
    },
  };

  it('возвращает совпавший атрибут, когда запрос не найден в заголовке', () => {
    expect(findMatchedAttr(row, '2053-ар')).toEqual({ label: 'Шифр', value: '2053-АР-01' });
    expect(findMatchedAttr(row, 'конструктивные')).toEqual({
      label: 'Раздел',
      value: 'Конструктивные решения',
    });
  });

  it('возвращает null, если запрос уже присутствует в заголовке или слишком короткий', () => {
    expect(findMatchedAttr(row, 'Корпус А')).toBeNull();
    expect(findMatchedAttr(row, '2')).toBeNull();
    expect(findMatchedAttr(row, 'несуществующий')).toBeNull();
  });
});
