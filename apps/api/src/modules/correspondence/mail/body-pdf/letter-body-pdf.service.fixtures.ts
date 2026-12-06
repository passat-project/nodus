import { Readable } from 'node:stream';

import { vi } from 'vitest';

import { LetterBodyPdfService } from './letter-body-pdf.service.js';

/** Фиксированный UUID тестового письма для юнит-тестов `LetterBodyPdfService`. */
export const TEST_LETTER_UUID = '00000000-0000-4000-8000-0000000000f1';

/** Набор фейковых зависимостей и шпионов для тестов `LetterBodyPdfService`. */
export interface LetterBodyPdfFakes {
  repo: {
    findDetailById: ReturnType<typeof vi.fn>;
    attachments: ReturnType<typeof vi.fn>;
    lock: ReturnType<typeof vi.fn>;
    hasBodyPdf: ReturnType<typeof vi.fn>;
    addBodyPdf: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
  };
  storage: {
    save: ReturnType<typeof vi.fn>;
    get: ReturnType<typeof vi.fn>;
    remove: ReturnType<typeof vi.fn>;
  };
  converter: { available: boolean; htmlToPdf: ReturnType<typeof vi.fn> };
  events: { letterId: string; changes: unknown[] }[];
  ocrRequests: { fileId: string; sourceKind: string }[];
  saved: { name: string; derivedFrom?: string }[];
  serviceRef: LetterBodyPdfService;
}

/** Создаёт потоковый ответ файлового хранилища из текстовой строки. */
export const contentOf = (text: string) => ({
  stream: Readable.from([text]),
  mime: 'text/html',
  name: 'x',
  size: text.length,
});

/** Собирает экземпляр `LetterBodyPdfService` со всеми фейковыми портами и шпионами. */
export function makeLetterBodyPdfFakes(
  overrides: {
    bodyMime?: string;
    html?: string;
    withMain?: boolean;
    withBodyPdf?: boolean;
    inline?: { fileId: string; contentId: string; mime?: string }[];
  } = {},
): LetterBodyPdfFakes {
  const events: { letterId: string; changes: unknown[] }[] = [];
  const ocrRequests: { fileId: string; sourceKind: string }[] = [];
  const saved: { name: string; derivedFrom?: string }[] = [];
  const inlineMimeById = new Map(
    (overrides.inline ?? []).map((asset) => [asset.fileId, asset.mime ?? 'image/png']),
  );
  const rows = [
    {
      id: 'body-1',
      fileId: 'file-body',
      role: 'body',
      sortOrder: 0,
      contentId: null,
      inline: false,
    },
    ...(overrides.inline ?? []).map((asset, i) => ({
      id: `inline-${i}`,
      fileId: asset.fileId,
      role: 'attachment',
      sortOrder: i + 1,
      contentId: asset.contentId,
      inline: true,
    })),
    ...(overrides.withMain
      ? [
          {
            id: 'main-1',
            fileId: 'file-main',
            role: 'main',
            sortOrder: 9,
            contentId: null,
            inline: false,
          },
        ]
      : []),
    ...(overrides.withBodyPdf
      ? [
          {
            id: 'pdf-1',
            fileId: 'file-pdf',
            role: 'body_pdf',
            sortOrder: 8,
            contentId: null,
            inline: false,
          },
        ]
      : []),
  ];
  const fakes = {
    repo: {
      findDetailById: vi.fn(async () => ({
        id: TEST_LETTER_UUID,
        deletedAt: null,
        mailParseIssue: false,
        mailBodyPdfIssue: false,
      })),
      attachments: vi.fn(async () => rows),
      lock: vi.fn(async () => undefined),
      hasBodyPdf: vi.fn(async () => false),
      addBodyPdf: vi.fn(async () => undefined),
      update: vi.fn(async () => undefined),
    },
    storage: {
      save: vi.fn(async (input: { name: string; derivedFrom?: string }) => {
        saved.push({ name: input.name, derivedFrom: input.derivedFrom });
        return { fileId: 'file-new-pdf' };
      }),
      get: vi.fn(async (fileId: string) => {
        if (fileId === 'file-body')
          return contentOf(overrides.html ?? '<html><head></head><body>Привет</body></html>');
        if (fileId.startsWith('file-img')) return contentOf('pngbytes');
        return null;
      }),
      remove: vi.fn(async () => undefined),
    },
    converter: {
      available: true,
      htmlToPdf: vi.fn(async () => Buffer.from('%PDF-mock')),
    },
    events,
    ocrRequests,
    saved,
  };
  const service = new LetterBodyPdfService(
    fakes.repo as never,
    { run: async (fn: (tx: unknown) => Promise<void>) => fn({}) } as never,
    {
      emit: vi.fn(
        async (
          _tx: unknown,
          name: string,
          payload: { letterId?: string; changes?: unknown[]; fileId?: string; sourceKind?: string },
        ) => {
          if (name === 'correspondence.letter_updated') {
            events.push({ letterId: payload.letterId!, changes: payload.changes! });
          } else if (name === 'file.ocr_requested') {
            ocrRequests.push({ fileId: payload.fileId!, sourceKind: payload.sourceKind! });
          }
        },
      ),
    } as never,
    fakes.storage as never,
    {
      refs: vi.fn(async (ids: string[]) =>
        ids.map((id) => ({
          id,
          name:
            id === 'file-body'
              ? overrides.bodyMime?.includes('html')
                ? 'Текст письма.html'
                : 'Текст письма.txt'
              : 'img.png',
          mime:
            id === 'file-body'
              ? (overrides.bodyMime ?? 'text/html')
              : (inlineMimeById.get(id) ?? 'image/png'),
          size: 100,
        })),
      ),
    } as never,
    fakes.converter as never,
    { info: () => undefined, warn: () => undefined, setContext: () => undefined } as never,
  );
  return { ...fakes, serviceRef: service };
}
