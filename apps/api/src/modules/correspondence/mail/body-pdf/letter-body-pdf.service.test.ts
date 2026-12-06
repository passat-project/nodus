import { Readable } from 'node:stream';

import { describe, expect, it, vi } from 'vitest';

import type { HtmlPdfAsset } from '../../../../core/ports/document-converter.port.js';
import { BODY_PDF_NAME, LetterBodyPdfService } from './letter-body-pdf.service.js';
import {
  contentOf,
  makeLetterBodyPdfFakes as makeFakes,
  TEST_LETTER_UUID as UUID,
} from './letter-body-pdf.service.fixtures.js';

describe('PDF-копия тела письма («Основной документ письма» #56)', () => {
  it('HTML-тело: печатный вид, cid-картинки ассетами (пустой contentId игнорируется), файл-вложение role body_pdf, событие выбора', async () => {
    const fakes = makeFakes({
      html: '<html><head><title>t</title></head><body>Привет <img src="cid:logo@x"></body></html>',
      inline: [
        { fileId: 'file-img-empty', contentId: '' },
        { fileId: 'file-img1', contentId: 'logo@x' },
      ],
    });
    const result = await fakes.serviceRef.convert(UUID);
    expect(result).toBe('created');
    const [html, assets] = (fakes.converter.htmlToPdf as unknown as ReturnType<typeof vi.fn>).mock
      .calls[0] as [string, HtmlPdfAsset[]];
    expect(html).toContain('img-0.png');
    expect(html).not.toContain('cid:logo@x');
    expect(html).toMatch(/<style>body\{background:#fff/);
    expect(assets).toHaveLength(1);
    expect(assets[0]!.mime).toBe('image/png');
    // Сохранение — производная тела, имя кандидата фиксировано.
    expect(fakes.saved[0]).toEqual({ name: BODY_PDF_NAME, derivedFrom: 'file-body' });
    // Роль body_pdf, событие «главный де-факто» (main не выбран).
    expect(fakes.repo.addBodyPdf).toHaveBeenCalledWith(expect.anything(), UUID, {
      fileId: 'file-new-pdf',
      sortOrder: expect.any(Number),
    });
    expect(fakes.events).toHaveLength(1);
    expect(fakes.events[0]!.changes).toEqual([
      { field: 'mainDocument', from: null, to: BODY_PDF_NAME },
    ]);
    expect(fakes.ocrRequests).toEqual([{ fileId: 'file-new-pdf', sourceKind: 'letter' }]);
  });

  it('копия уже есть — идемпотентный пропуск без конвертации', async () => {
    const fakes = makeFakes({ withBodyPdf: true });
    const result = await fakes.serviceRef.convert(UUID);
    expect(result).toBe('skipped');
    expect(fakes.converter.htmlToPdf).not.toHaveBeenCalled();
  });

  it('текст-тело — читательская обёртка без ассетов', async () => {
    const fakes = makeFakes({ bodyMime: 'text/plain', html: 'План <на 3> дня' });
    await fakes.serviceRef.convert(UUID);
    const [html, assets] = (fakes.converter.htmlToPdf as unknown as ReturnType<typeof vi.fn>).mock
      .calls[0] as [string, HtmlPdfAsset[]];
    expect(html).toContain('<pre>План &lt;на 3&gt; дня</pre>');
    expect(assets).toHaveLength(0);
  });

  it('main уже выбран — событие «главный де-факто» не эмитится, но body_pdf ставится в OCR', async () => {
    const fakes = makeFakes({ withMain: true });
    await fakes.serviceRef.convert(UUID);
    expect(fakes.events).toHaveLength(0);
    expect(fakes.ocrRequests).toEqual([{ fileId: 'file-new-pdf', sourceKind: 'letter' }]);
  });

  it('гонка постановок: роль занята — файл компенсируется, тихий skipped', async () => {
    const fakes = makeFakes();
    fakes.repo.hasBodyPdf.mockResolvedValueOnce(true);
    const result = await fakes.serviceRef.convert(UUID);
    expect(result).toBe('skipped');
    expect(fakes.storage.remove).toHaveBeenCalledWith(['file-new-pdf']);
  });

  it('отказ конвертера — флаг письма (деградация без падения)', async () => {
    const fakes = makeFakes();
    fakes.converter.htmlToPdf.mockRejectedValueOnce(new Error('Gotenberg down'));
    const service = fakes.serviceRef;
    await expect(service.convert(UUID)).rejects.toThrow('Gotenberg down');
    await service.markIssue(UUID, new Error('x'));
    expect(fakes.repo.update).toHaveBeenCalledWith(expect.anything(), UUID, {
      mailBodyPdfIssue: true,
    });
  });

  it('вырезает опасные теги HTML перед рендером и не эмитит OCR для конфиденциального письма (#1264)', async () => {
    const fakes = makeFakes({
      html: '<html><head><meta http-equiv="refresh" content="0;url=http://x"></head><body><script>alert(1)</script><iframe src="http://x"></iframe>Текст</body></html>',
    });
    fakes.repo.findDetailById.mockResolvedValue({
      id: UUID,
      deletedAt: null,
      mailParseIssue: false,
      mailBodyPdfIssue: false,
      confidential: true,
    });
    await fakes.serviceRef.convert(UUID);
    const [html] = (fakes.converter.htmlToPdf as unknown as ReturnType<typeof vi.fn>).mock
      .calls[0] as [string, HtmlPdfAsset[]];
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<iframe');
    expect(html).not.toContain('http-equiv="refresh"');
    expect(html).toContain('Текст');
    expect(fakes.ocrRequests).toHaveLength(0);
  });

  it('при теле > 10 МБ сразу ставит mailBodyPdfIssue и возвращает skipped без ретраев, а большой ассет заменяет заглушкой', async () => {
    const fakes = makeFakes({
      html: '<img src="cid:big">',
      inline: [{ fileId: 'file-img-big', contentId: 'big' }],
    });
    const bigBody = Buffer.alloc(11 * 1024 * 1024, 0x61);
    fakes.storage.get.mockResolvedValueOnce({
      stream: Readable.from([bigBody]),
      mime: 'text/html',
      name: 'body.html',
      size: bigBody.length,
    });
    expect(await fakes.serviceRef.convert(UUID)).toBe('skipped');
    expect(fakes.converter.htmlToPdf).not.toHaveBeenCalled();
    expect(fakes.repo.update).toHaveBeenCalledWith(expect.anything(), UUID, {
      mailBodyPdfIssue: true,
    });

    fakes.storage.get
      .mockResolvedValueOnce(contentOf('<img src="cid:big">'))
      .mockResolvedValueOnce({
        stream: Readable.from([Buffer.alloc(11 * 1024 * 1024, 0x62)]),
        mime: 'image/png',
        name: 'big.png',
        size: 100,
      });
    await fakes.serviceRef.convert(UUID);
    const [html, assets] = (fakes.converter.htmlToPdf as unknown as ReturnType<typeof vi.fn>).mock
      .calls[0] as [string, HtmlPdfAsset[]];
    expect(html).toContain('data:image/png;base64,');
    expect(assets).toHaveLength(0);
  });

  it('отсекает тело > 10 МБ по метаданным без скачивания, а отсутствие файла ретраит ошибкой', async () => {
    const fakes = makeFakes();
    // Подменяем метаданные: size > 10 МБ → даже не дергаем storage.get.
    const serviceWithHugeMeta = new LetterBodyPdfService(
      fakes.repo as never,
      { run: async (fn: (tx: unknown) => Promise<void>) => fn({}) } as never,
      { emit: vi.fn() } as never,
      fakes.storage as never,
      {
        refs: vi.fn(async () => [
          { id: 'file-body', name: 'Текст письма.html', mime: 'text/html', size: 11 * 1024 * 1024 },
        ]),
      } as never,
      fakes.converter as never,
      { info: () => undefined, warn: () => undefined, setContext: () => undefined } as never,
    );
    expect(await serviceWithHugeMeta.convert(UUID)).toBe('skipped');
    expect(fakes.storage.get).not.toHaveBeenCalled();
    expect(fakes.repo.update).toHaveBeenCalledWith(expect.anything(), UUID, {
      mailBodyPdfIssue: true,
    });

    // Отсутствующий объект в хранилище (транзиентный сбой) по-прежнему бросает для ретрая BullMQ.
    fakes.storage.get.mockResolvedValueOnce(null);
    await expect(fakes.serviceRef.convert(UUID)).rejects.toThrow('Body missing');
  });

  it('отбрасывает inline image/svg+xml и text/css (заменяет заглушкой, не шлёт в Gotenberg), пропуская растровый allow-list', async () => {
    const fakes = makeFakes({
      html: '<img src="cid:svg1"><img src="cid:css1"><img src="cid:ok1"><img src="cid:ico1">',
      inline: [
        { fileId: 'file-img-svg', contentId: 'svg1', mime: 'image/svg+xml' },
        { fileId: 'file-img-css', contentId: 'css1', mime: 'text/css; charset=utf-8' },
        { fileId: 'file-img-webp', contentId: 'ok1', mime: 'image/webp' },
        { fileId: 'file-img-ico', contentId: 'ico1', mime: 'image/vnd.microsoft.icon' },
      ],
    });
    expect(await fakes.serviceRef.convert(UUID)).toBe('created');
    const [html, assets] = (fakes.converter.htmlToPdf as unknown as ReturnType<typeof vi.fn>).mock
      .calls[0] as [string, HtmlPdfAsset[]];
    expect(assets.map((a) => ({ name: a.name, mime: a.mime }))).toEqual([
      { name: 'img-2.webp', mime: 'image/webp' },
      { name: 'img-3.ico', mime: 'image/vnd.microsoft.icon' },
    ]);
    expect(html).not.toContain('.svg');
    expect(html).not.toContain('.css');
    expect(html).toContain('img-2.webp');
    expect(html).toContain('img-3.ico');
    expect(html).toContain('data:image/png;base64,');
    // Запрещённые inline-ассеты даже не скачиваются из хранилища.
    expect(fakes.storage.get).not.toHaveBeenCalledWith('file-img-svg');
    expect(fakes.storage.get).not.toHaveBeenCalledWith('file-img-css');
  });

  it('ловит MailHtmlTooComplexError на AFE-бомбе и ставит mailBodyPdfIssue без ретраев BullMQ', async () => {
    const payload1k = 'a'.repeat(1_000);
    const afeBomb = `<p><a href="https://x.com/${payload1k}"><b title="${payload1k}"><i title="${payload1k}"><u title="${payload1k}"><s title="${payload1k}">1</p>${'<p>2</p>'.repeat(4_000)}`;
    const fakes = makeFakes({ html: afeBomb });

    expect(await fakes.serviceRef.convert(UUID)).toBe('skipped');
    expect(fakes.converter.htmlToPdf).not.toHaveBeenCalled();
    expect(fakes.repo.update).toHaveBeenCalledWith(expect.anything(), UUID, {
      mailBodyPdfIssue: true,
    });
  });
});
