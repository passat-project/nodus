import { describe, expect, it } from 'vitest';

import {
  classifyPdfPages,
  mapOcrResultPages,
  mergePdfTriageWithExisting,
  skippedSinglePage,
} from './file-ocr.helpers.js';

describe('file-ocr повторный triage и граничные случаи (#1264)', () => {
  it('mergePdfTriageWithExisting сохраняет уже ready OCR-страницы и ставит в очередь только оставшиеся', () => {
    const { initialPages, ocrNeeded } = classifyPdfPages([
      { page: 1, text: '' },
      { page: 2, text: '' },
      { page: 3, text: '' },
    ]);
    const existing = [
      { page: 1, text: 'Готовая шапка', source: 'ocr', confidence: 0.95, ocrStatus: 'ready' },
      { page: 2, text: '', source: 'ocr', confidence: null, ocrStatus: 'failed' },
    ];
    const merged = mergePdfTriageWithExisting(initialPages, ocrNeeded, existing);
    expect(merged.remainingOcrPages).toEqual([2, 3]);
    expect(merged.pagesToWrite.map((p) => p.page)).toEqual([2, 3]);
    expect(merged.hasReady).toBe(true);
  });

  it('mapOcrResultPages помечает пропавшую страницу failed и для image, не только для pdf', () => {
    const mapped = mapOcrResultPages('image', [1], []);
    expect(mapped).toEqual([
      { page: 1, text: '', source: 'ocr', confidence: null, ocrStatus: 'failed' },
    ]);
  });

  it('skippedSinglePage возвращает единичную пропущенную OCR-страницу', () => {
    expect(skippedSinglePage()).toEqual([
      { page: 1, text: '', source: 'ocr', confidence: null, ocrStatus: 'skipped' },
    ]);
  });
});
