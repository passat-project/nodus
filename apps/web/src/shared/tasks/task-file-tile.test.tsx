import { describe, expect, it } from 'vitest';

import { extractFileExtensionBadge, formatMiddleFilename } from './task-file-tile.js';

describe('task-file-tile helpers (#495)', () => {
  it('extractFileExtensionBadge выделяет расширение в верхнем регистре и фолбэк FILE', () => {
    expect(extractFileExtensionBadge('чертёж-КЖ-01.dwg')).toBe('DWG');
    expect(extractFileExtensionBadge('пояснительная-записка.docx')).toBe('DOCX');
    expect(extractFileExtensionBadge('без-расширения')).toBe('FILE');
    expect(extractFileExtensionBadge('.hidden')).toBe('FILE');
  });

  it('formatMiddleFilename сохраняет начало имени и расширение при усечении', () => {
    expect(formatMiddleFilename('смета.pdf', 22)).toEqual({ base: 'смета', ext: '.pdf' });

    const long = formatMiddleFilename('4РУ. Реконструкция заготовки.dwg', 22);
    expect(long.ext).toBe('.dwg');
    expect(long.base).toContain('…');
    expect(long.base.startsWith('4РУ. Рекон')).toBe(true);
    expect(long.base.endsWith('овки')).toBe(true);
    expect(long.base.length + long.ext.length).toBeLessThanOrEqual(22);
  });
});
