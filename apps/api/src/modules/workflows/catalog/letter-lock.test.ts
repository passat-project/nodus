import { ErrorCode } from '@nodus/contracts';
import { describe, expect, it } from 'vitest';

import { assertLetterCatalogEditable, isLetterCatalogLocked } from './letter-lock.js';

describe('замок каталога писем (#55, Р4/O4)', () => {
  it('входящие открыты в #463, исходящие заперты до #464', () => {
    expect(isLetterCatalogLocked('incoming')).toBe(false);
    expect(isLetterCatalogLocked('outgoing')).toBe(true);
    expect(isLetterCatalogLocked(null)).toBe(false);
    expect(isLetterCatalogLocked('task')).toBe(false);
  });

  it('правка входящего письма разрешена, исходящего — 409 с причиной', () => {
    expect(() =>
      assertLetterCatalogEditable({ category: 'letter', direction: 'incoming' }),
    ).not.toThrow();
    expect(() =>
      assertLetterCatalogEditable({ category: 'letter', direction: 'outgoing' }),
    ).toThrowError(
      expect.objectContaining({
        code: ErrorCode.PROCESS_TYPE_SYSTEM_LOCKED,
        details: expect.objectContaining({ reason: 'letter_catalog' }),
      }),
    );
  });

  it('задачи не задеты замком', () => {
    expect(() => assertLetterCatalogEditable({ category: 'task', direction: null })).not.toThrow();
  });
});
