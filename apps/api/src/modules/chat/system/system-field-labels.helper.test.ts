import { describe, expect, it, vi } from 'vitest';

import {
  buildCustomFieldChangeItems,
  buildLetterCustomFieldItem,
  formatProjectVisibilityLabel,
  formatSystemIsoDate,
  formatTaskPriorityLabel,
  resolveInlineUserNames,
  shortUserName,
  truncateInline,
} from './system-field-labels.helper.js';

describe('system-field-labels.helper (#733)', () => {
  it('сокращает ФИО, обрезает длинный текст и резолвит список имён с extraCount', async () => {
    expect(shortUserName('Климович Александр Сергеевич')).toBe('Александр Климович');
    expect(shortUserName('Воронич Алина')).toBe('Воронич Алина');
    expect(truncateInline('  Очень   длинная  строка ', 10)).toBe('Очень дли…');

    const profiles = {
      findRefs: vi.fn().mockResolvedValue([
        { id: 'u1', displayName: 'Иванов Иван Иванович', avatarUrl: null },
        { id: 'u2', displayName: 'Петров Пётр', avatarUrl: null },
        { id: 'u3', displayName: 'Сидорова Анна Петровна', avatarUrl: null },
      ]),
    };
    const res = await resolveInlineUserNames(profiles as never, ['u1', 'u2', 'u3', 'u4', 'u5']);
    expect(res).toEqual({
      userNames: ['Иван Иванов', 'Петров Пётр', 'Анна Сидорова'],
      extraCount: 2,
    });
  });

  it('форматирует даты, приоритет и видимость проекта', () => {
    const now2026 = new Date('2026-12-10T10:00:00.000Z');
    expect(formatSystemIsoDate('2026-12-15T15:00:00.000Z', true, now2026)).toBe('15.12 18:00');
    expect(formatSystemIsoDate('2027-02-12T14:00:00.000Z', true, now2026)).toBe('12.02.2027 17:00');
    expect(formatSystemIsoDate('2026-12-31T22:30:00.000Z', true, now2026)).toBe('01.01.2027 01:30');
    expect(formatSystemIsoDate('2026-12-15', false, now2026)).toBe('15.12.2026');
    expect(formatSystemIsoDate('not-a-date')).toBeNull();
    expect(formatTaskPriorityLabel('high')).toBeTruthy();
    expect(formatProjectVisibilityLabel('secret')).toBe('Секретный');
  });

  it('форматирует безопасные кастомные атрибуты и скрывает значения ссылочных (ADR-0050)', async () => {
    const registry = {
      definitions: vi.fn().mockResolvedValue([
        { id: 'f-text', name: 'Шифр', type: 'text' },
        { id: 'f-bool', name: 'Экспертиза', type: 'bool' },
        { id: 'f-dur', name: 'Норматив', type: 'duration' },
        { id: 'f-money', name: 'Бюджет', type: 'money' },
        { id: 'f-proj', name: 'Смежный проект', type: 'project' },
      ]),
    };
    const items = await buildCustomFieldChangeItems(
      [
        { fieldId: 'f-text', from: 'АР', to: 'КР' },
        { fieldId: 'f-bool', from: false, to: true },
        { fieldId: 'f-dur', from: 60, to: 95 },
        { fieldId: 'f-money', from: null, to: { amount: 5000, currency: 'BYN' } as never },
        {
          fieldId: 'f-proj',
          from: '00000000-0000-4000-8000-000000000001',
          to: '00000000-0000-4000-8000-000000000002',
        },
      ],
      { registry: registry as never },
    );
    expect(items).toEqual([
      { label: 'Шифр', from: 'АР', to: 'КР', source: 'custom_field' },
      { label: 'Экспертиза', from: 'Нет', to: 'Да', source: 'custom_field' },
      { label: 'Норматив', from: '1:00', to: '1:35', source: 'custom_field' },
      { label: 'Бюджет', to: '5000 BYN', source: 'custom_field' },
      { label: 'Смежный проект', source: 'custom_field' },
    ]);

    const letterCf = await buildLetterCustomFieldItem('f-text', 'Вх-1', 'Вх-2', {
      registry: registry as never,
    });
    expect(letterCf).toEqual({ label: 'Шифр', from: 'Вх-1', to: 'Вх-2', source: 'custom_field' });

    // Fail-closed: при отсутствии определения атрибута значения не раскрываются.
    const unknownCf = await buildCustomFieldChangeItems(
      [{ fieldId: 'f-deleted', from: 'Секрет-1', to: 'Секрет-2' }],
      { registry: registry as never },
    );
    expect(unknownCf).toEqual([{ label: 'Атрибут', source: 'custom_field' }]);
  });
});
