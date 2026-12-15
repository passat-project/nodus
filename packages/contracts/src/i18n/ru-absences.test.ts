import { describe, expect, it } from 'vitest';

import { ui } from '../index.js';

/**
 * Строки модуля отсутствий (#1097): каждая шаблонная функция собирается без
 * исключений и не даёт пустого текста — тест ловит опечатки в подстановках
 * раньше, чем их увидит пользователь.
 */
const sample = (length: number): unknown[] =>
  Array.from({ length }, (_, index) => (index === 0 ? 3 : 'декабря'));

const walk = (value: unknown, path: string, found: string[] = []): string[] => {
  if (typeof value === 'function') {
    const text = (value as (...rest: unknown[]) => unknown)(...sample(value.length));
    expect(typeof text, path).toBe('string');
    expect(String(text).length, path).toBeGreaterThan(0);
    found.push(path);
    return found;
  }
  if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) walk(item, `${path}.${key}`, found);
  }
  return found;
};

describe('строки отсутствий (#1097)', () => {
  it('шаблонные функции собираются и не пустые', () => {
    const calls = walk(ui.absences, 'ui.absences');
    expect(calls.length).toBeGreaterThan(10);
  });

  it('подписи причин и статусов на месте', () => {
    expect(Object.keys(ui.absences.types)).toHaveLength(13);
    expect(ui.absences.planned).toBe('Запланировано');
    expect(ui.absences.confirmed).toBe('Оформлено');
    expect(ui.absences.rejected).toBe('Отклонено');
  });
});
