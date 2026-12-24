import { describe, expect, it, vi } from 'vitest';

import { LetterFileAccess } from '../access/letter-file-access.js';
import { LetterSearchSourceProvider } from './letter-search-source.provider.js';

describe('Correspondence OCR: LetterSearchSourceProvider и LetterFileAccess.isTextDenied (#1246)', () => {
  it('LetterSearchSourceProvider подмешивает текст вложений только не-конфиденциальным письмам и поддерживает loadByFile', async () => {
    const now = new Date();
    const openLetter = {
      id: '11111111-1111-4111-8111-111111111111',
      regNumber: 'ВХ-100',
      subject: 'Поставка систем',
      theirNumber: '16-02/4941',
      direction: 'incoming',
      counterpartyId: null,
      registrarId: null,
      addresseeId: null,
      projectId: null,
      confidential: false,
      registeredAt: now,
      receivedAt: now,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
      participants: [],
      attachments: [{ fileId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }],
      attachedRefs: [],
    };
    const secretLetter = {
      ...openLetter,
      id: '22222222-2222-4222-8222-222222222222',
      confidential: true,
      attachments: [{ fileId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' }],
    };

    const prisma = { letter: { findMany: vi.fn(async () => [openLetter, secretLetter]) } };
    const fileReader = {
      refs: vi.fn(async () => [
        { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'scan.pdf' },
        { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'secret.pdf' },
      ]),
    };
    const fileTextReader = {
      excerpts: vi.fn(async () => [
        { fileId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', excerpt: 'Договор поставки № 01/2026' },
      ]),
    };

    const provider = new LetterSearchSourceProvider(
      prisma as never,
      fileReader as never,
      fileTextReader as never,
    );
    const docs = await provider.loadByFile('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');

    expect(fileTextReader.excerpts).toHaveBeenCalledWith(
      ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'],
      1_500,
    );
    expect(docs).toHaveLength(2);
    const openDoc = docs[0] as { body: string; keywords?: string; attachmentFileIds?: string[] };
    const secretDoc = docs[1] as { body: string; keywords?: string; attachmentFileIds?: string[] };
    expect(openDoc.keywords).toContain('Договор поставки № 01/2026');
    expect(openDoc.attachmentFileIds).toEqual(['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa']);
    expect(secretDoc.body).not.toContain('Договор поставки');
    expect(secretDoc.keywords ?? '').not.toContain('Договор поставки');
    expect(secretDoc.attachmentFileIds).toEqual([]);
  });

  it('LetterFileAccess.isTextDenied блокирует конфиденциальные и удалённые письма', async () => {
    const lettersRepo = { visibilityByFile: vi.fn() };
    const access = new LetterFileAccess(
      lettersRepo as never,
      { effectivePermissions: vi.fn() } as never,
    );

    lettersRepo.visibilityByFile.mockResolvedValueOnce([]);
    expect(await access.isTextDenied('f1')).toBe(false);

    lettersRepo.visibilityByFile.mockResolvedValueOnce([
      { deletedAt: new Date(), confidential: false },
    ]);
    expect(await access.isTextDenied('f2')).toBe(true);

    lettersRepo.visibilityByFile.mockResolvedValueOnce([{ deletedAt: null, confidential: true }]);
    expect(await access.isTextDenied('f3')).toBe(true);

    lettersRepo.visibilityByFile.mockResolvedValueOnce([{ deletedAt: null, confidential: false }]);
    expect(await access.isTextDenied('f4')).toBe(false);
  });
});
