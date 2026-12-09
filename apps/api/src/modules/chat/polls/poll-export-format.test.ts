import { describe, expect, it } from 'vitest';

import {
  autoFilterFeature,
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

describe('Excel-выгрузка: autoFilterFeature и workbook.xml (#1350)', () => {
  const sampleRanges = [null, { sheetName: 'Голоса', range: 'A1:H2' }];

  it('заполняет существующий пустой <definedNames/> без создания дубликата', () => {
    const transform = autoFilterFeature(sampleRanges).files.transform['xl/workbook.xml'].transform;
    const xml = '<workbook><sheets><sheet/><sheet/></sheets><definedNames/><calcPr/></workbook>';
    const result = transform(xml, [{}, {}]);

    expect(result.match(/<definedNames\b/g)).toHaveLength(1);
    expect(result).toContain(
      '<definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="1" hidden="1">&apos;Голоса&apos;!$A$1:$H$2</definedName></definedNames><calcPr/>',
    );
  });

  it('дописывает внутрь уже непустого <definedNames>...</definedNames>', () => {
    const transform = autoFilterFeature(sampleRanges).files.transform['xl/workbook.xml'].transform;
    const xml =
      '<workbook><sheets><sheet/><sheet/></sheets><definedNames><definedName name="Custom">1</definedName></definedNames><calcPr/></workbook>';
    const result = transform(xml, [{}, {}]);

    expect(result.match(/<definedNames\b/g)).toHaveLength(1);
    expect(result).toContain(
      '<definedName name="Custom">1</definedName><definedName name="_xlnm._FilterDatabase"',
    );
  });

  it('вставляет <definedNames> перед <calcPr> или </workbook>, если тега не было', () => {
    const transform = autoFilterFeature(sampleRanges).files.transform['xl/workbook.xml'].transform;
    const withCalcPr = transform('<workbook><sheets/><calcPr/></workbook>', [{}, {}]);
    expect(withCalcPr.indexOf('<definedNames>')).toBeLessThan(withCalcPr.indexOf('<calcPr/>'));

    const withoutCalcPr = transform('<workbook><sheets/></workbook>', [{}, {}]);
    expect(withoutCalcPr).toContain('</definedNames></workbook>');
  });

  it('отбрасывает диапазоны с localSheetId за пределами фактического числа листов', () => {
    const transform = autoFilterFeature(sampleRanges).files.transform['xl/workbook.xml'].transform;
    const xml = '<workbook><sheets><sheet/></sheets><definedNames/><calcPr/></workbook>';
    // В книге только один лист (индекс 0), диапазон для индекса 1 не должен попасть в XML.
    expect(transform(xml, [{}])).toBe(xml);
  });

  it('не искажает спецпоследовательности $ в имени листа при замене', () => {
    const transform = autoFilterFeature([{ sheetName: 'Итог $& $1', range: 'A1:B2' }]).files
      .transform['xl/workbook.xml'].transform;
    const xml = '<workbook><sheets><sheet/></sheets><definedNames/><calcPr/></workbook>';
    const result = transform(xml, [{}]);

    expect(result).toContain('&apos;Итог $&amp; $1&apos;!$A$1:$B$2');
    expect(result.match(/<definedNames\b/g)).toHaveLength(1);
  });
});
