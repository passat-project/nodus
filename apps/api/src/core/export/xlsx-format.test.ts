import { describe, expect, it } from 'vitest';

import { excelSafeText, safeXlsxSheetName, xmlEscape } from './xlsx-format.js';

/** Регрессионные тесты форматирования и санитизации значений Excel (OOXML). */
describe('xlsx-format: excelSafeText, safeXlsxSheetName, xmlEscape', () => {
  it('экранирует строки с обычным и полноширинным стартом формулы', () => {
    expect(excelSafeText('=SUM(A1:A2)')).toBe("'=SUM(A1:A2)");
    expect(excelSafeText('  +1+1')).toBe("'  +1+1");
    expect(excelSafeText('\u00a0=1+1')).toBe("'\u00a0=1+1");
    expect(excelSafeText('＝CMD|calc')).toBe("'＝CMD|calc");
    expect(excelSafeText('Обычный текст')).toBe('Обычный текст');
  });

  it('вырезает XML-невалидные и невидимые символы ДО проверки формулы', () => {
    expect(excelSafeText('\u000b=SUM(1,2)')).toBe("'=SUM(1,2)");
    expect(excelSafeText('\u000c+2+2')).toBe("'+2+2");
    expect(excelSafeText('\u007f-2-2')).toBe("'-2-2");
    expect(excelSafeText('\ufffd=1+1')).toBe("'=1+1");
    expect(excelSafeText('\u200b=1+1')).toBe("'=1+1");
    expect(excelSafeText('\ufeff@SUM(1,2)')).toBe("'@SUM(1,2)");
    expect(excelSafeText('\u0080=1+1')).toBe("'=1+1");
    expect(excelSafeText('\u009f=1+1')).toBe("'=1+1");
    expect(excelSafeText('\ufdd0=1+1')).toBe("'=1+1");
    expect(excelSafeText('\ud800=1+1')).toBe("'=1+1");
    expect(excelSafeText('\ud83f\udffe=1+1')).toBe("'=1+1");
    expect(excelSafeText('｜SUM(1,2)')).toBe("'｜SUM(1,2)");
    // Переводы строк и табуляции допустимы в XML и сохраняются.
    expect(excelSafeText('Строка 1\nСтрока 2\tOK')).toBe('Строка 1\nСтрока 2\tOK');
  });

  it('safeXlsxSheetName удаляет управляющие символы, краевые апострофы и зарезервированное History', () => {
    expect(safeXlsxSheetName("'\u0001Сводка [1]: тест*'", new Set())).toBe('Сводка 1 тест');
    expect(safeXlsxSheetName('History', new Set())).toBe('История');
    expect(safeXlsxSheetName('history', new Set())).toBe('История');
    expect(safeXlsxSheetName("'''", new Set())).toBe('Лист');
    const longWithTrail = `${'A'.repeat(30)} 'extra`;
    const safeLong = safeXlsxSheetName(longWithTrail, new Set());
    expect(safeLong.length).toBeLessThanOrEqual(31);
    expect(safeLong.endsWith("'")).toBe(false);
    // Эмодзи (суррогатная пара) на границе 31 символа не разрывается в одиночный суррогат.
    const emojiName = `${'A'.repeat(30)}😀tail`;
    const safeEmoji = safeXlsxSheetName(emojiName, new Set());
    expect(Array.from(safeEmoji).length).toBeLessThanOrEqual(31);
    expect(/[\uD800-\uDFFF]/.test(safeEmoji.replace(/\p{Extended_Pictographic}/gu, ''))).toBe(
      false,
    );
  });

  it('xmlEscape удаляет невалидные XML-символы и экранирует спецсимволы', () => {
    expect(xmlEscape('A\u0000\u000b<B>&"C"\'D\'')).toBe(
      'A&lt;B&gt;&amp;&quot;C&quot;&apos;D&apos;',
    );
  });
});
