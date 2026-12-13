import { useCallback, type RefObject } from 'react';

import { COLUMN_BREATHING, measureColumnContent } from './column-content.js';

/**
 * Автоподбор ширины колонки по самому широкому элементу (двойной клик на
 * ручке или Enter, модель Excel, #1490): измеряет все ячейки данных
 * `[data-cell-field]` и заголовок `[data-header-field]` через общий
 * `measureColumnContent` (независимо от обёрток строк, групп `<section>` и
 * тега `<style>` в хедере), добавляет воздух `COLUMN_BREATHING` и зажимает
 * ширину в целые px в пределах `minWidth..maxWidth`.
 */
export function useAutoFitColumn(
  containerRef: RefObject<HTMLElement | null>,
  setWidth: (fieldId: string, width: number) => void,
) {
  return useCallback(
    (fieldId: string, minWidth: number, maxWidth: number) => {
      const container = containerRef.current;
      if (!container) return;
      const measured = measureColumnContent(container, fieldId);
      if (measured !== null && measured > 0) {
        const target = Math.min(
          maxWidth,
          Math.max(minWidth, Math.ceil(measured) + COLUMN_BREATHING),
        );
        setWidth(fieldId, Math.round(target));
      }
    },
    [containerRef, setWidth],
  );
}
