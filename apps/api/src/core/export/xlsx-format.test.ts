import { describe, expect, it } from 'vitest';

import { excelSafeText } from './xlsx-format.js';

/** Регрессионные тесты защиты от Excel Formula Injection (SEC-13, W1-20). */
describe('excelSafeText (W1-20)', () => {
  it('экранирует формулы с обычным и полноширинным стартом', () => {
    expect(excelSafeText('=SUM(A1:A2)')).toBe("'=SUM(A1:A2)");
    expect(excelSafeText('  +1+1')).toBe("'  +1+1");
    expect(excelSafeText('\u00a0=1+1')).toBe("'\u00a0=1+1");
    expect(excelSafeText('＝CMD|calc')).toBe("'＝CMD|calc");
    expect(excelSafeText('Обычный текст')).toBe('Обычный текст');
  });

  it('вырезает XML-невалидные и невидимые символы ДО проверки формулы', () => {
    expect(excelSafeText("\u000b=CMD|' /C calc'!A0")).toBe("'=CMD|' /C calc'!A0");
    expect(excelSafeText('\u000c+2+2')).toBe("'+2+2");
    expect(excelSafeText('\u007f-2-2')).toBe("'-2-2");
    expect(excelSafeText('\ufffd=HYPERLINK("http://evil")')).toBe('\'=HYPERLINK("http://evil")');
    expect(excelSafeText('\u200b=1+1')).toBe("'=1+1");
    expect(excelSafeText('\ufeff@SUM(1,2)')).toBe("'@SUM(1,2)");
    // Диапазоны, удаляемые write-excel-file/removeInvalidXmlCharacters.js: C1, noncharacters, суррогаты, ｜.
    expect(excelSafeText('\u0080=1+1')).toBe("'=1+1");
    expect(excelSafeText('\u009f=HYPERLINK("http://evil")')).toBe('\'=HYPERLINK("http://evil")');
    expect(excelSafeText('\ufdd0=1+1')).toBe("'=1+1");
    expect(excelSafeText('\ud800=1+1')).toBe("'=1+1");
    expect(excelSafeText('\ud83f\udffe=1+1')).toBe("'=1+1");
    expect(excelSafeText('｜CMD|calc')).toBe("'｜CMD|calc");
    // Переводы строк и табуляции допустимы в XML и сохраняются.
    expect(excelSafeText('Строка 1\nСтрока 2\tOK')).toBe('Строка 1\nСтрока 2\tOK');
  });
});
