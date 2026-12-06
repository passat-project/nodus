import { Readable } from 'node:stream';

import { describe, expect, it, vi } from 'vitest';

import { LetterBodyPdfService } from './letter-body-pdf.service.js';

/**
 * Тесты идемпотентности и снятия ложного флага `mailBodyPdfIssue` (#1269):
 * проверяют защиту под `FOR UPDATE` в `markIssue` и сброс устаревшей жёлтой плашки
 * в `convert`, когда копия `body_pdf` уже существует (в т.ч. после гонки).
 */
describe('LetterBodyPdfService — защита флага mailBodyPdfIssue (#1269)', () => {
  const TX = { tag: 'tx-issue' };

  /** Собирает минимальный экземпляр сервиса со стабами для проверки `mailBodyPdfIssue`. */
  function makeService(overrides: {
    hasBodyPdf?: boolean;
    withBodyPdfAttachment?: boolean;
    mailBodyPdfIssue?: boolean;
  }) {
    const lock = vi.fn(async () => undefined);
    const hasBodyPdf = vi.fn(async () => overrides.hasBodyPdf ?? false);
    const update = vi.fn(async () => undefined);
    const remove = vi.fn(async () => undefined);
    const htmlToPdf = vi.fn(async () => Buffer.from('%PDF-1.4'));
    const warn = vi.fn();
    const detail = {
      id: 'letter-1',
      deletedAt: null,
      mailParseIssue: false,
      mailBodyPdfIssue: overrides.mailBodyPdfIssue ?? true,
      confidential: false,
    };
    const attachments = [
      { fileId: 'f-body', role: 'body', inline: false, contentId: null, sortOrder: 0 },
      ...(overrides.withBodyPdfAttachment
        ? [{ fileId: 'f-pdf', role: 'body_pdf', inline: false, contentId: null, sortOrder: 1 }]
        : []),
    ];
    const service = new LetterBodyPdfService(
      {
        findDetailById: vi.fn(async () => detail),
        attachments: vi.fn(async () => attachments),
        lock,
        hasBodyPdf,
        addBodyPdf: vi.fn(async () => undefined),
        update,
      } as never,
      { run: async (fn: (tx: unknown) => Promise<unknown>) => fn(TX) } as never,
      { emit: vi.fn(async () => undefined) } as never,
      {
        get: vi.fn(async () => ({
          stream: Readable.from([Buffer.from('plain text')]),
          mime: 'text/plain',
          name: 'body.txt',
          size: 10,
        })),
        save: vi.fn(async () => ({ fileId: 'f-new-pdf' })),
        remove,
      } as never,
      { refs: vi.fn(async () => [{ id: 'f-body', mime: 'text/plain', size: 10 }]) } as never,
      { available: true, htmlToPdf } as never,
      { setContext: vi.fn(), info: vi.fn(), warn } as never,
    );
    return { service, lock, hasBodyPdf, update, remove, htmlToPdf, warn };
  }

  it('markIssue под lock не ставит mailBodyPdfIssue при наличии body_pdf, а сбрасывает ложный флаг', async () => {
    const { service, lock, hasBodyPdf, update, warn } = makeService({ hasBodyPdf: true });

    await service.markIssue('letter-1', new Error('stale retry failed'));

    expect(lock).toHaveBeenCalledWith(TX, 'letter-1');
    expect(hasBodyPdf).toHaveBeenCalledWith(TX, 'letter-1');
    expect(update).toHaveBeenCalledWith(TX, 'letter-1', { mailBodyPdfIssue: false });
    expect(warn).not.toHaveBeenCalled();
  });

  it('markIssue под lock выставляет mailBodyPdfIssue=true, если body_pdf действительно отсутствует', async () => {
    const { service, lock, hasBodyPdf, update, warn } = makeService({ hasBodyPdf: false });

    await service.markIssue('letter-1', new Error('gotenberg timeout'));

    expect(lock).toHaveBeenCalledWith(TX, 'letter-1');
    expect(hasBodyPdf).toHaveBeenCalledWith(TX, 'letter-1');
    expect(update).toHaveBeenCalledWith(TX, 'letter-1', { mailBodyPdfIssue: true });
    expect(warn).toHaveBeenCalledOnce();
  });

  it('convert при уже существующем body_pdf сбрасывает стоящий mailBodyPdfIssue в false без вызова Gotenberg', async () => {
    const { service, lock, update, htmlToPdf } = makeService({
      withBodyPdfAttachment: true,
      mailBodyPdfIssue: true,
    });

    expect(await service.convert('letter-1')).toBe('skipped');
    expect(htmlToPdf).not.toHaveBeenCalled();
    expect(lock).toHaveBeenCalledWith(TX, 'letter-1');
    expect(update).toHaveBeenCalledWith(TX, 'letter-1', { mailBodyPdfIssue: false });
  });

  it('convert при гонке hasBodyPdf=true внутри tx сбрасывает mailBodyPdfIssue и удаляет дубликат файла', async () => {
    const { service, update, remove } = makeService({
      hasBodyPdf: true,
      withBodyPdfAttachment: false,
      mailBodyPdfIssue: true,
    });

    expect(await service.convert('letter-1')).toBe('skipped');
    expect(update).toHaveBeenCalledWith(TX, 'letter-1', { mailBodyPdfIssue: false });
    expect(remove).toHaveBeenCalledWith(['f-new-pdf']);
  });
});
