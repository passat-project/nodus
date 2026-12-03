import { describe, expect, it } from 'vitest';

import {
  excelSafeText,
  headerCell,
  labelCell,
  questionCell,
  textCell,
  titleCell,
  valueCell,
} from './poll-export-format.js';

describe('Excel-выгрузка: защита от формул (#1121)', () => {
  it('опасные начала экранируются ведущей кавычкой', () => {
    expect(excelSafeText('=CMD|calc')).toBe("'=CMD|calc");
    expect(excelSafeText('+1+1')).toBe("'+1+1");
    expect(excelSafeText('-2+3')).toBe("'-2+3");
    expect(excelSafeText('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(excelSafeText('\t=HYPERLINK("x")')).toBe('\'\t=HYPERLINK("x")');
    expect(excelSafeText('＝1+1')).toBe("'＝1+1");
    // Обычный текст не трогаем.
    expect(excelSafeText('Корпус № 1')).toBe('Корпус № 1');
  });

  it('все текстовые ячейки выгружаются как текст (format @)', () => {
    const cells = [
      titleCell('=1+1'),
      questionCell('=1+1'),
      labelCell('=1+1'),
      valueCell('=1+1'),
      headerCell('=1+1'),
      textCell('=1+1'),
    ] as Array<{ format?: string; value?: unknown }>;
    for (const cell of cells) {
      expect(cell.format).toBe('@');
      expect(String(cell.value).startsWith("'")).toBe(true);
    }
  });
});
