import { describe, expect, it } from 'vitest';

import { assertLetterCatalogEditable, isLetterCatalogLocked } from './letter-lock.js';

describe('замок каталога писем (#55, #463, #464)', () => {
  it('входящие (#463) и исходящие (#464) открыты для редактирования', () => {
    expect(isLetterCatalogLocked('incoming')).toBe(false);
    expect(isLetterCatalogLocked('outgoing')).toBe(false);
    expect(isLetterCatalogLocked(null)).toBe(false);
    expect(isLetterCatalogLocked('task')).toBe(false);
  });

  it('правка входящего и исходящего писем разрешена', () => {
    expect(() =>
      assertLetterCatalogEditable({ category: 'letter', direction: 'incoming' }),
    ).not.toThrow();
    expect(() =>
      assertLetterCatalogEditable({ category: 'letter', direction: 'outgoing' }),
    ).not.toThrow();
  });

  it('задачи не задеты замком', () => {
    expect(() => assertLetterCatalogEditable({ category: 'task', direction: null })).not.toThrow();
  });
});
