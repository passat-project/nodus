import { describe, expect, it } from 'vitest';

import { fitTopBarTabs, TOP_BAR_MORE_WIDTH_FALLBACK } from './top-bar-tabs-overflow.js';

describe('fitTopBarTabs (#1881)', () => {
  const reports = [118, 79, 95, 134];

  it('все вкладки помещаются — «Ещё» не нужна', () => {
    expect(fitTopBarTabs(reports, 500, 88)).toBe(4);
  });

  it('на 1024 px вкладка «Права доступа» уходит в «Ещё», а не обрезается', () => {
    // ~343 px под полосу вкладок: «Мои отчёты» + «Общие» + «Ещё» (88) = 285.
    expect(fitTopBarTabs(reports, 343, 88)).toBe(2);
  });

  it('широкое окно — показывает все, узкое — только «Ещё»', () => {
    expect(fitTopBarTabs(reports, 1000, 88)).toBe(4);
    expect(fitTopBarTabs(reports, 150, 88)).toBe(0);
  });

  it('без ширины (jsdom/до замера) показывает все вкладки', () => {
    expect(fitTopBarTabs(reports, 0, 88)).toBe(4);
    expect(fitTopBarTabs([], 0, 88)).toBe(0);
  });

  it('нулевая ширина «Ещё» заменяется fallback-константой', () => {
    expect(fitTopBarTabs(reports, 300, 0)).toBe(
      fitTopBarTabs(reports, 300, TOP_BAR_MORE_WIDTH_FALLBACK),
    );
  });
});
