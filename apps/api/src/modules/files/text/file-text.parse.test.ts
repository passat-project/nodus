import { beforeEach, describe, expect, it, vi } from 'vitest';

import { FILE_TEXT_LIMITS } from './file-text.config.js';
import { magicMatches, parseAttachmentText } from './file-text.parse.js';

/**
 * Разбор вложений (#922): потолки страниц/знаков, скан без текстового слоя,
 * ZIP-бюджет DOCX. Парсеры PDF/DOCX подменены — тест держит нашу логику
 * пределов и честных пометок, не чужой парсер. Изоляция разбора в worker —
 * `file-text.runner.test.ts`.
 */

const pdfDocument = vi.hoisted(() => ({
  pages: [] as string[],
  numPages: 0,
  cleanup: vi.fn(async () => undefined),
  pageCleanup: vi.fn(() => true),
  getPage: vi.fn(),
}));

const getDocumentProxy = vi.hoisted(() => vi.fn());

vi.mock('unpdf', () => ({ getDocumentProxy }));

vi.mock('mammoth', () => ({
  default: { extractRawText: vi.fn(async () => ({ value: 'Текст акта', messages: [] })) },
}));

getDocumentProxy.mockImplementation(async () => {
  pdfDocument.getPage = vi.fn(async (number: number) => {
    const lines = pdfDocument.pages[number - 1]!.split('\n');
    let index = 0;
    // Поток текста (PDF.js 6): страница отдаёт чанки, caps применяются на
    // лету. `getTextContent` намеренно не реализован — его быть не должно.
    const stream = {
      getReader: () => ({
        read: async () =>
          index < lines.length
            ? { done: false, value: { items: [{ str: lines[index++]!, hasEOL: true }] } }
            : { done: true },
        cancel: async () => undefined,
        releaseLock: () => undefined,
      }),
    };
    return { streamTextContent: () => stream, cleanup: pdfDocument.pageCleanup };
  });
  return pdfDocument;
});

const PDF_BUFFER = Buffer.from('%PDF-1.7\n');

interface ZipEntry {
  name: string;
  method?: 0 | 8;
  data: Buffer;
  /** Ложный размер в каталоге (бомба с подменой заголовка). */
  declaredUncompressed?: number;
}

/** Минимальный ZIP (stored или deflate) — фикстура бюджета DOCX. */
function zipBuffer(entries: readonly ZipEntry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const method = entry.method ?? 0;
    const uncompressed = entry.declaredUncompressed ?? entry.data.length;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(0, 14); // CRC не проверяется бюджетом
    local.writeUInt32LE(entry.data.length, 18);
    local.writeUInt32LE(uncompressed, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(entry.data.length, 20);
    central.writeUInt32LE(uncompressed, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, entry.data);
    centrals.push(central, name);
    offset += 30 + name.length + entry.data.length;
  }
  const centralBuffer = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuffer, eocd]);
}

const DOCX_BUFFER = zipBuffer([
  { name: 'word/document.xml', data: Buffer.from('<document>Текст акта</document>') },
]);

describe('parseAttachmentText: PDF', () => {
  beforeEach(() => {
    pdfDocument.pages = ['Страница один', 'Страница два'];
    pdfDocument.numPages = 2;
    pdfDocument.cleanup.mockClear();
    pdfDocument.pageCleanup.mockClear();
    getDocumentProxy.mockClear();
  });

  it('идёт по страницам, нумерует и освобождает документ и каждую страницу', async () => {
    const result = await parseAttachmentText(PDF_BUFFER, 'pdf');
    expect(result.kind).toBe('pdf');
    expect(result.totalPages).toBe(2);
    expect(result.pages.map((page) => page.page)).toEqual([1, 2]);
    expect(result.pages[0]!.text).toContain('Страница один');
    expect(result.truncated).toBe(false);
    expect(pdfDocument.pageCleanup).toHaveBeenCalledTimes(2);
    expect(pdfDocument.cleanup).toHaveBeenCalled();
  });

  it('передаёт PDF в getDocumentProxy как zero-copy Uint8Array поверх того же ArrayBuffer', async () => {
    await parseAttachmentText(PDF_BUFFER, 'pdf');
    expect(getDocumentProxy).toHaveBeenCalledWith(expect.any(Uint8Array));
    const passed = getDocumentProxy.mock.calls[0]?.[0] as Uint8Array;
    expect(passed.buffer).toBe(PDF_BUFFER.buffer);
    expect(passed.byteOffset).toBe(PDF_BUFFER.byteOffset);
    expect(passed.byteLength).toBe(PDF_BUFFER.byteLength);
  });

  it('страница без текста помечается как скан, содержимое не выдумывается', async () => {
    pdfDocument.pages = ['Достаточно длинный текст страницы для акта', '   '];
    const result = await parseAttachmentText(PDF_BUFFER, 'pdf');
    expect(result.scannedPages).toEqual([2]);
  });

  it('потолок страниц и знаков ставит truncated', async () => {
    pdfDocument.pages = Array.from({ length: FILE_TEXT_LIMITS.maxPages + 5 }, () => 'Текст');
    pdfDocument.numPages = pdfDocument.pages.length;
    const result = await parseAttachmentText(PDF_BUFFER, 'pdf');
    expect(result.pages).toHaveLength(FILE_TEXT_LIMITS.maxPages);
    expect(result.truncated).toBe(true);
  });

  it('не-PDF содержимое с расширением .pdf — FILE_TEXT_INVALID', async () => {
    await expect(parseAttachmentText(Buffer.from('PK\u0003\u0004'), 'pdf')).rejects.toMatchObject({
      code: 'FILE_TEXT_INVALID',
    });
  });

  it('принимает смещённый %PDF- в первых 1024 байтах (ISO 32000-1) и отклоняет за пределами', async () => {
    const prefixed = Buffer.concat([Buffer.alloc(500, 0x00), Buffer.from('%PDF-1.7\n')]);
    expect(magicMatches(prefixed, 'pdf')).toBe(true);
    const result = await parseAttachmentText(prefixed, 'pdf');
    expect(result.kind).toBe('pdf');

    const tooLate = Buffer.concat([Buffer.alloc(1024, 0x20), Buffer.from('%PDF-1.7\n')]);
    expect(magicMatches(tooLate, 'pdf')).toBe(false);
    await expect(parseAttachmentText(tooLate, 'pdf')).rejects.toMatchObject({
      code: 'FILE_TEXT_INVALID',
    });
  });
});

describe('parseAttachmentText: DOCX', () => {
  it('отдаёт текст одной страницей без числа страниц', async () => {
    const result = await parseAttachmentText(DOCX_BUFFER, 'docx');
    expect(result.kind).toBe('docx');
    expect(result.totalPages).toBeNull();
    expect(result.pages).toEqual([{ page: 1, text: 'Текст акта' }]);
  });

  it('ZIP-бомба по заявленному размеру — FILE_TEXT_TOO_LARGE', async () => {
    const bomb = zipBuffer([
      {
        name: 'word/document.xml',
        data: Buffer.from('<document>Текст</document>'),
        declaredUncompressed: FILE_TEXT_LIMITS.maxUncompressedBytes + 1,
      },
    ]);
    await expect(parseAttachmentText(bomb, 'docx')).rejects.toMatchObject({
      code: 'FILE_TEXT_TOO_LARGE',
    });
  });

  it('бомба с ложным размером в заголовке — фактическая распаковка под потолком', async () => {
    const { deflateRawSync } = await import('node:zlib');
    // 70 МБ нулей сжимаются в ~70 КБ; заголовок врёт, что распакуется 100 байт.
    const packed = deflateRawSync(Buffer.alloc(70 * 1024 * 1024));
    const bomb = zipBuffer([
      {
        name: 'word/document.xml',
        method: 8,
        data: packed,
        declaredUncompressed: 100,
      },
    ]);
    await expect(parseAttachmentText(bomb, 'docx')).rejects.toMatchObject({
      code: 'FILE_TEXT_TOO_LARGE',
    });
  });

  it('бомба в ДРУГОЙ части DOCX (styles.xml) — бюджет по всем записям', async () => {
    const { deflateRawSync } = await import('node:zlib');
    // mammoth читает не только document.xml: styles/numbering/footnotes тоже.
    // Ложный размер в заголовке styles.xml не должен проходить бюджет.
    const packed = deflateRawSync(Buffer.alloc(70 * 1024 * 1024));
    const bomb = zipBuffer([
      { name: 'word/document.xml', data: Buffer.from('<document>Текст</document>') },
      { name: 'word/styles.xml', method: 8, data: packed, declaredUncompressed: 100 },
    ]);
    await expect(parseAttachmentText(bomb, 'docx')).rejects.toMatchObject({
      code: 'FILE_TEXT_TOO_LARGE',
    });
  });

  it('скрытая запись за пределами EOCD — FILE_TEXT_INVALID, а не обход бюджета', async () => {
    const buffer = zipBuffer([
      { name: 'word/document.xml', data: Buffer.from('<document>Текст</document>') },
      { name: 'word/styles.xml', data: Buffer.from('<styles/>') },
    ]);
    // EOCD — последние 22 байта; занижаем число записей до одной.
    const eocd = buffer.length - 22;
    buffer.writeUInt16LE(1, eocd + 8);
    buffer.writeUInt16LE(1, eocd + 10);
    await expect(parseAttachmentText(buffer, 'docx')).rejects.toMatchObject({
      code: 'FILE_TEXT_INVALID',
    });
  });

  it('промежуток между каталогом и EOCD (reader.zero JSZip) — FILE_TEXT_INVALID', async () => {
    const buffer = zipBuffer([
      { name: 'word/document.xml', data: Buffer.from('<document>Текст</document>') },
      { name: 'word/styles.xml', data: Buffer.from('<styles/>') },
    ]);
    // Приманка: каталог «заканчивается» на первой записи, за ней до EOCD
    // лежит вторая — JSZip сдвинул бы чтения на этот промежуток.
    const eocd = buffer.length - 22;
    buffer.writeUInt16LE(1, eocd + 8);
    buffer.writeUInt16LE(1, eocd + 10);
    buffer.writeUInt32LE(46 + Buffer.byteLength('word/document.xml'), eocd + 12);
    await expect(parseAttachmentText(buffer, 'docx')).rejects.toMatchObject({
      code: 'FILE_TEXT_INVALID',
    });
  });

  it('ZIP64-обход через disk-поля EOCD — FILE_TEXT_TOO_LARGE/INVALID', async () => {
    // JSZip включает ZIP64 по 0xFFFF любого из шести полей EOCD, включая
    // entries-on-disk: бюджет обязан сверять их все (security-ревью 18.11.2026).
    const entriesOnDisk = zipBuffer([
      { name: 'word/document.xml', data: Buffer.from('<document>Текст</document>') },
    ]);
    const entriesEocd = entriesOnDisk.length - 22;
    entriesOnDisk.writeUInt16LE(0xffff, entriesEocd + 8);
    await expect(parseAttachmentText(entriesOnDisk, 'docx')).rejects.toMatchObject({
      code: 'FILE_TEXT_TOO_LARGE',
    });

    const disk = zipBuffer([
      { name: 'word/document.xml', data: Buffer.from('<document>Текст</document>') },
    ]);
    disk.writeUInt16LE(1, disk.length - 22 + 4);
    await expect(parseAttachmentText(disk, 'docx')).rejects.toMatchObject({
      code: 'FILE_TEXT_INVALID',
    });

    const mismatch = zipBuffer([
      { name: 'word/document.xml', data: Buffer.from('<document>Текст</document>') },
      { name: 'word/styles.xml', data: Buffer.from('<styles/>') },
    ]);
    mismatch.writeUInt16LE(1, mismatch.length - 22 + 8);
    await expect(parseAttachmentText(mismatch, 'docx')).rejects.toMatchObject({
      code: 'FILE_TEXT_INVALID',
    });
  });

  it('ZIP64-локатор в комментарии EOCD — FILE_TEXT_INVALID', async () => {
    const base = zipBuffer([
      { name: 'word/document.xml', data: Buffer.from('<document>Текст</document>') },
    ]);
    // Локатор ZIP64 дописан комментарием: JSZip нашёл бы скрытый каталог.
    const locator = Buffer.from([
      0x50, 0x4b, 0x06, 0x07, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    ]);
    const buffer = Buffer.concat([base, locator]);
    buffer.writeUInt16LE(locator.length, base.length - 22 + 20);
    await expect(parseAttachmentText(buffer, 'docx')).rejects.toMatchObject({
      code: 'FILE_TEXT_INVALID',
    });
  });

  it('остальные ZIP64-поля EOCD и записи отвергаются', async () => {
    const entries = (): Buffer =>
      zipBuffer([{ name: 'word/document.xml', data: Buffer.from('<document>Текст</document>') }]);
    // declaredEntries = 0xFFFF (любое из шести полей включает ZIP64 в JSZip).
    const declared = entries();
    declared.writeUInt16LE(0xffff, declared.length - 22 + 10);
    await expect(parseAttachmentText(declared, 'docx')).rejects.toMatchObject({
      code: 'FILE_TEXT_TOO_LARGE',
    });
    // centralSize / centralOffset = 0xFFFFFFFF.
    for (const shift of [12, 16]) {
      const buffer = entries();
      buffer.writeUInt32LE(0xffffffff, buffer.length - 22 + shift);
      await expect(parseAttachmentText(buffer, 'docx')).rejects.toMatchObject({
        code: 'FILE_TEXT_TOO_LARGE',
      });
    }
    // ZIP64-размеры записи центрального каталога.
    const sizes = entries();
    const eocd = sizes.length - 22;
    const central = sizes.readUInt32LE(eocd + 16);
    sizes.writeUInt32LE(0xffffffff, central + 20);
    sizes.writeUInt32LE(0xffffffff, central + 24);
    await expect(parseAttachmentText(sizes, 'docx')).rejects.toMatchObject({
      code: 'FILE_TEXT_TOO_LARGE',
    });
    // ZIP64 EOCD (PK\x06\x06) в комментарии — как и локатор, признак подмены.
    const eocd64 = Buffer.concat([Buffer.from([0x50, 0x4b, 0x06, 0x06]), Buffer.alloc(16)]);
    const commented = Buffer.concat([entries(), eocd64]);
    commented.writeUInt16LE(eocd64.length, entries().length - 22 + 20);
    await expect(parseAttachmentText(commented, 'docx')).rejects.toMatchObject({
      code: 'FILE_TEXT_INVALID',
    });
  });

  it('magic: DOCX по ZIP-сигнатуре', () => {
    expect(magicMatches(DOCX_BUFFER, 'docx')).toBe(true);
    expect(magicMatches(Buffer.from('nope'), 'docx')).toBe(false);
  });
});
