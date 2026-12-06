import { describe, expect, it } from 'vitest';

import { detectOcrFileKind, magicMatchesImage, triagePageText } from './file-text.triage.js';

describe('triagePageText', () => {
  it('помечает пустую страницу как empty → needsOcr', () => {
    expect(triagePageText('   \n\t ')).toEqual({
      needsOcr: true,
      reason: 'empty',
      alnumCount: 0,
    });
  });

  it('помечает страницу со штампом < 30 символов как too_short → needsOcr', () => {
    const res = triagePageText('Лист 1\nСтр. 2 из 5');
    expect(res.needsOcr).toBe(true);
    expect(res.reason).toBe('too_short');
  });

  it('детектирует битый CMap / AutoCAD SHX (Latin Extended-B / IPA вместо кириллицы)', () => {
    const belarusBroken = 'ȺȾɄɊɕɌȺȿ ȺɄɐɕəɇȿɊɇȺȿ ɌȺȼȺɊɕɋɌȼȺ «ɇȿɌɊɕ ɇȿɀɕɇ»';
    const autocadBroken = '-3,100\nǸǷǯǩǹǷǻǼȁǮǶǱȈ\nǕǩǶǷǵǮǻǹȄ ǭǴȈ ǱǰǵǮǹǮǶǱȈ';
    expect(triagePageText(belarusBroken)).toMatchObject({ needsOcr: true, reason: 'broken_cmap' });
    expect(triagePageText(autocadBroken)).toMatchObject({ needsOcr: true, reason: 'broken_cmap' });
  });

  it('детектирует бракованный встроенный English-OCR сканера поверх русского договора', () => {
    const garbled1 =
      'AOf OBOP IIOCT,43KU .ffs CIUZ0A6_6tIO r. Jlrc6arur Z.l, O6i{a{ c.?or4Mocr6 AoroBopa cocrff}nser 36 60';
    const garbled2 =
      '- HoMep fioroaopa; - HoMep narlagnofi; - r{&cJlo t 6.5 Ha ocHosa aa Arra-pe*JlaMaqi{n B ycra}ro Jr';
    expect(triagePageText(garbled1)).toMatchObject({ needsOcr: true, reason: 'garbled_ocr' });
    expect(triagePageText(garbled2)).toMatchObject({ needsOcr: true, reason: 'garbled_ocr' });
  });

  it('пропускает чистый цифровой русский и белорусский текст без OCR', () => {
    const text =
      'Республика Беларусь, 220100, г. Минск, ул. Сурганова, д. 10. Договор поставки оборудования № 16-02/4941 от 08.06.2026.';
    expect(triagePageText(text)).toMatchObject({ needsOcr: false, reason: 'digital' });
  });

  it('пропускает чистый английский документ и технические шифры/ГОСТ без OCR', () => {
    const english =
      'Equipment Supply Agreement No. NLK-ZCB-2024/02 dated February 23, 2024 between CITIC International Cooperation Co., Ltd. and Customer.';
    expect(triagePageText(english)).toMatchObject({ needsOcr: false, reason: 'digital' });
  });
});

describe('detectOcrFileKind & magicMatchesImage', () => {
  it('корректно распознаёт PDF, DOCX и растровые форматы включая TIFF и HEIC', () => {
    expect(detectOcrFileKind('scan.pdf', 'application/pdf')).toBe('pdf');
    expect(detectOcrFileKind('act.docx', 'application/octet-stream')).toBe('docx');
    expect(detectOcrFileKind('photo.HEIC', 'application/octet-stream')).toBe('image');
    expect(detectOcrFileKind('pages.tif', 'image/tiff')).toBe('image');
    expect(detectOcrFileKind('sheet.jpg', 'image/jpeg')).toBe('image');
    expect(detectOcrFileKind('archive.zip', 'application/zip')).toBeNull();
  });

  it('проверяет magic-байты JPEG, PNG, WEBP, BMP, TIFF, HEIC и отклоняет мусор', () => {
    expect(magicMatchesImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]))).toBe(
      true,
    );
    expect(
      magicMatchesImage(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])),
    ).toBe(true);
    expect(magicMatchesImage(Buffer.from('RIFF1234WEBP', 'latin1'))).toBe(true);
    expect(magicMatchesImage(Buffer.from([0x49, 0x49, 0x2a, 0x00, 0, 0, 0, 0, 0, 0, 0, 0]))).toBe(
      true,
    );
    expect(magicMatchesImage(Buffer.from('\x00\x00\x00\x18ftypheic', 'latin1'))).toBe(true);
    expect(magicMatchesImage(Buffer.from('%PDF-1.7\n1 0 obj', 'latin1'))).toBe(false);
  });
});
