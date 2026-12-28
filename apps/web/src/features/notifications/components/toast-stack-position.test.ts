import { describe, expect, it } from 'vitest';

import { toastColumnTopClass } from './toast-stack-position.js';

describe('toastColumnTopClass: отступ колонки тостов (#1811)', () => {
  it('в «Отчётах» опускает колонку ниже двух рядов шапки', () => {
    expect(toastColumnTopClass('/reports')).toBe('top-[calc(15rem+14px)]');
    expect(toastColumnTopClass('/reports/my')).toBe('top-[calc(15rem+14px)]');
    expect(toastColumnTopClass('/reports/my', true)).toBe('top-[calc(15rem+14px)]');
  });

  it('в мобильном «Календаре» опускает колонку ниже двухрядного тулбара', () => {
    expect(toastColumnTopClass('/calendar', true)).toBe('top-[calc(17.5rem+14px)]');
    expect(toastColumnTopClass('/calendar', false)).toBe('top-[calc(10rem+14px)]');
  });

  it('в остальных разделах — отступ ниже топбара и шапки раздела', () => {
    expect(toastColumnTopClass('/')).toBe('top-[calc(10rem+14px)]');
    expect(toastColumnTopClass('/tasks')).toBe('top-[calc(10rem+14px)]');
    expect(toastColumnTopClass('/tasks', true)).toBe('top-[calc(10rem+14px)]');
  });
});
