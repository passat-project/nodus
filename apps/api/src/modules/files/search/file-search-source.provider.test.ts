import { describe, expect, it, vi } from 'vitest';

import { buildFileNameKeywords, FileSearchSourceProvider } from './file-search-source.provider.js';

const FILE_PDF = '11111111-1111-4111-8111-111111111111';
const FILE_CONF = '22222222-2222-4222-8222-222222222222';
const FILE_INFECTED = '33333333-3333-4333-8333-333333333333';
const FILE_AVATAR = '44444444-4444-4444-8444-444444444444';
const OWNER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function makeFileRow(
  overrides: Partial<{
    id: string;
    key: string;
    name: string;
    mime: string;
    size: number;
    version: number;
    scanStatus: string;
    derivedFrom: string | null;
    deletedAt: Date | null;
    createdAt: Date;
    versions: { createdAt: Date }[];
    textExtract: { updatedAt: Date } | null;
  }> = {},
) {
  return {
    id: FILE_PDF,
    key: 'files/2026/12/akt.pdf',
    ownerId: OWNER_ID,
    version: 1,
    name: 'Акт_КС-2_март_2026.pdf',
    mime: 'application/pdf',
    size: 20480,
    scanStatus: 'clean',
    derivedFrom: null,
    createdAt: new Date('2026-12-20T10:00:00.000Z'),
    deletedAt: null,
    versions: [],
    textExtract: null,
    ...overrides,
  };
}

describe('buildFileNameKeywords (#1833)', () => {
  it('разбивает подчёркивания, дефисы, camelCase, границы букв/цифр и добавляет расширение', () => {
    expect(buildFileNameKeywords('Акт_КС-2_март_2026.pdf')).toBe('Акт КС 2 март 2026 pdf');
    expect(buildFileNameKeywords('SmetaReport2026.xlsx')).toBe('Smeta Report 2026 xlsx');
  });
});

describe('FileSearchSourceProvider (#1833, ADR-0050)', () => {
  it('индексирует открытый PDF с текстом и attachmentFileIds, а конфиденциальный — без текста (confidential=true)', async () => {
    const prisma = {
      fileObject: {
        findMany: vi.fn(async () => [
          makeFileRow({
            id: FILE_PDF,
            versions: [{ createdAt: new Date('2026-12-21T12:00:00.000Z') }],
          }),
          makeFileRow({
            id: FILE_CONF,
            name: 'Секретный_договор.pdf',
          }),
          makeFileRow({
            id: FILE_INFECTED,
            name: 'virus.pdf',
            scanStatus: 'infected',
          }),
          makeFileRow({
            id: FILE_AVATAR,
            key: 'avatars/user-1.webp',
            name: 'avatar.webp',
            mime: 'image/webp',
          }),
        ]),
      },
    };
    const fileAccess = {
      filterTextDenied: vi.fn(async () => new Set([FILE_CONF])),
    };
    const fileTexts = {
      excerpts: vi.fn(async (ids: string[]) =>
        ids.map((fileId) => ({ fileId, excerpt: 'Подтверждающие материалы по объекту' })),
      ),
    };

    const provider = new FileSearchSourceProvider(
      prisma as never,
      fileAccess as never,
      fileTexts as never,
    );
    const docs = await provider.load([FILE_PDF, FILE_CONF, FILE_INFECTED, FILE_AVATAR]);

    const pdfDoc = docs.find((d) => d.id === FILE_PDF);
    expect(pdfDoc && !('deleted' in pdfDoc)).toBe(true);
    if (pdfDoc && !('deleted' in pdfDoc)) {
      expect(pdfDoc.aclKind).toBe('file');
      expect(pdfDoc.confidential).toBe(false);
      expect(pdfDoc.aiExcluded).toBe(false);
      expect(pdfDoc.body).toBe('Подтверждающие материалы по объекту');
      expect(pdfDoc.attachmentFileIds).toEqual([FILE_PDF]);
      expect(pdfDoc.keywords).toContain('pdf');
      expect(pdfDoc.payload).toMatchObject({ ext: 'pdf', mime: 'application/pdf', size: 20480 });
      expect(pdfDoc.sourceUpdatedAt.toISOString()).toBe('2026-12-21T12:00:00.000Z');
    }

    // Конфиденциальный файл индексируется по имени для instant-поиска участникам, но без OCR-текста и с aiExcluded=true.
    const confDoc = docs.find((d) => d.id === FILE_CONF);
    expect(confDoc && !('deleted' in confDoc)).toBe(true);
    if (confDoc && !('deleted' in confDoc)) {
      expect(confDoc.confidential).toBe(true);
      expect(confDoc.aiExcluded).toBe(true);
      expect(confDoc.body).toBe('');
      expect(confDoc.attachmentFileIds).toEqual([]);
    }
    expect(fileTexts.excerpts).toHaveBeenCalledWith([FILE_PDF], 3_000);

    // Заражённый и системный (avatars/) файлы отдаются как tombstones с монотонной меткой >= createdAt.
    const infectedDoc = docs.find((d) => d.id === FILE_INFECTED);
    expect(infectedDoc && 'deleted' in infectedDoc && infectedDoc.deleted).toBe(true);
    if (infectedDoc && 'deleted' in infectedDoc) {
      expect(infectedDoc.sourceUpdatedAt.getTime()).toBeGreaterThanOrEqual(
        new Date('2026-12-20T10:00:00.000Z').getTime(),
      );
    }
    const avatarDoc = docs.find((d) => d.id === FILE_AVATAR);
    expect(avatarDoc && 'deleted' in avatarDoc && avatarDoc.deleted).toBe(true);
  });

  it('работает fail-closed при отсутствии FileAccessRegistry (ADR-0050)', async () => {
    const prisma = {
      fileObject: { findMany: vi.fn(async () => [makeFileRow({ id: FILE_PDF })]) },
    };
    const provider = new FileSearchSourceProvider(prisma as never);
    const [doc] = await provider.load([FILE_PDF]);
    expect(doc && !('deleted' in doc)).toBe(true);
    if (doc && !('deleted' in doc)) {
      expect(doc.confidential).toBe(true);
      expect(doc.aiExcluded).toBe(true);
      expect(doc.body).toBe('');
      expect(doc.attachmentFileIds).toEqual([]);
    }
  });
});
