import { describe, expect, it, vi } from 'vitest';

import { KbSearchSourceProvider } from './kb-search-source.provider.js';

/**
 * Юнит-тесты `KbSearchSourceProvider` (#1208):
 * опубликованная статья даёт `SearchSourceRow` (`aclKind: 'kb'`, `spaceId`, `pathLabel`),
 * а черновики, папки, архив и архивные базы знаний отдаются как tombstone `deleted: true`.
 */
describe('KbSearchSourceProvider', () => {
  const spaceId = '00000000-0000-4000-8000-000000000100';
  const folderId = '00000000-0000-4000-8000-000000000200';
  const publishedId = '00000000-0000-4000-8000-000000000201';
  const draftId = '00000000-0000-4000-8000-000000000202';
  const now = new Date('2026-12-02T10:00:00.000Z');

  it('индексирует опубликованную статью с крошками и заголовками и отдаёт tombstone для черновика', async () => {
    const findMany = vi
      .fn()
      .mockResolvedValueOnce([
        {
          id: publishedId,
          spaceId,
          kind: 'page',
          title: 'Регламент BIM',
          contentMarkdown: '## Моделирование\n\nИспользуйте **единый** шаблон.',
          status: 'published',
          authorId: '00000000-0000-4000-8000-000000000010',
          createdAt: now,
          updatedAt: now,
          space: { id: spaceId, kind: 'corporate', projectId: null, archivedAt: null },
        },
        {
          id: draftId,
          spaceId,
          kind: 'page',
          title: 'Секретный черновик',
          contentMarkdown: 'Не публиковать',
          status: 'draft',
          authorId: '00000000-0000-4000-8000-000000000010',
          createdAt: now,
          updatedAt: now,
          space: { id: spaceId, kind: 'corporate', projectId: null, archivedAt: null },
        },
      ])
      .mockResolvedValueOnce([
        {
          id: folderId,
          spaceId,
          parentId: null,
          kind: 'folder',
          title: 'Стандарты',
          status: 'published',
        },
        {
          id: publishedId,
          spaceId,
          parentId: folderId,
          kind: 'page',
          title: 'Регламент BIM',
          status: 'published',
        },
      ]);

    const prisma = { kbPage: { findMany } };
    const provider = new KbSearchSourceProvider(prisma as never);
    const docs = await provider.load([publishedId, draftId]);

    expect(docs).toHaveLength(2);
    expect(docs[0]).toMatchObject({
      type: 'kb_page',
      id: publishedId,
      aclKind: 'kb',
      spaceId,
      projectId: null,
      title: 'Регламент BIM',
      payload: {
        spaceId,
        spaceKind: 'corporate',
        projectId: null,
        pathLabel: 'Стандарты',
      },
    });
    expect('keywords' in docs[0]! && docs[0].keywords).toContain('Стандарты');
    expect('keywords' in docs[0]! && docs[0].keywords).toContain('Моделирование');
    expect(docs[1]).toEqual({
      type: 'kb_page',
      id: draftId,
      deleted: true,
      sourceUpdatedAt: now,
    });
  });

  it('loadBySpace отдаёт tombstone для всех статей архивной базы знаний', async () => {
    const prisma = {
      kbPage: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: publishedId,
            spaceId,
            kind: 'page',
            title: 'Архивная статья',
            contentMarkdown: 'Текст',
            status: 'published',
            authorId: '00000000-0000-4000-8000-000000000010',
            createdAt: now,
            updatedAt: now,
            space: { id: spaceId, kind: 'corporate', projectId: null, archivedAt: now },
          },
        ]),
      },
    };
    const provider = new KbSearchSourceProvider(prisma as never);
    const docs = await provider.loadBySpace(spaceId);
    expect(docs).toEqual([
      { type: 'kb_page', id: publishedId, deleted: true, sourceUpdatedAt: now },
    ]);
  });

  it('не индексирует опубликованную статью под черновым родителем (отдаёт tombstone без утечки)', async () => {
    const findMany = vi
      .fn()
      .mockResolvedValueOnce([
        {
          id: publishedId,
          spaceId,
          kind: 'page',
          title: 'Дочерняя статья',
          contentMarkdown: 'Контент',
          status: 'published',
          authorId: '00000000-0000-4000-8000-000000000010',
          createdAt: now,
          updatedAt: now,
          space: { id: spaceId, kind: 'corporate', projectId: null, archivedAt: null },
        },
      ])
      .mockResolvedValueOnce([
        {
          id: draftId,
          spaceId,
          parentId: null,
          kind: 'page',
          title: 'Скрытый черновик',
          status: 'draft',
        },
        {
          id: publishedId,
          spaceId,
          parentId: draftId,
          kind: 'page',
          title: 'Дочерняя статья',
          status: 'published',
        },
      ]);

    const provider = new KbSearchSourceProvider({ kbPage: { findMany } } as never);
    const docs = await provider.load([publishedId]);
    expect(docs).toEqual([
      { type: 'kb_page', id: publishedId, deleted: true, sourceUpdatedAt: now },
    ]);
  });

  it('scan возвращает и опубликованные статьи, и tombstone-записи для черновиков/архива без обрыва курсора', async () => {
    const findMany = vi
      .fn()
      .mockResolvedValueOnce([
        {
          id: publishedId,
          spaceId,
          kind: 'page',
          title: 'Опубликованная',
          contentMarkdown: 'Текст',
          status: 'published',
          authorId: '00000000-0000-4000-8000-000000000010',
          createdAt: now,
          updatedAt: now,
          space: { id: spaceId, kind: 'corporate', projectId: null, archivedAt: null },
        },
        {
          id: draftId,
          spaceId,
          kind: 'page',
          title: 'Черновик',
          contentMarkdown: 'Скрытый',
          status: 'draft',
          authorId: '00000000-0000-4000-8000-000000000010',
          createdAt: now,
          updatedAt: now,
          space: { id: spaceId, kind: 'corporate', projectId: null, archivedAt: null },
        },
      ])
      .mockResolvedValueOnce([
        {
          id: publishedId,
          spaceId,
          parentId: null,
          kind: 'page',
          title: 'Опубликованная',
          status: 'published',
        },
      ]);

    const provider = new KbSearchSourceProvider({ kbPage: { findMany } } as never);
    const page = await provider.scan(null, 50);
    expect(page.next).toBeNull();
    expect(page.rows).toHaveLength(2);
    expect(page.rows[0]).toMatchObject({ id: publishedId, title: 'Опубликованная' });
    expect(page.rows[1]).toEqual({
      type: 'kb_page',
      id: draftId,
      deleted: true,
      sourceUpdatedAt: now,
    });
  });

  it('заполняет attachmentFileIds, подмешивает OCR-выдержки и переиндексирует по loadByFile без утечки черновиков (#1250)', async () => {
    const fileId = '00000000-0000-4000-8000-000000000999';
    const findMany = vi
      .fn()
      .mockResolvedValueOnce([
        {
          id: publishedId,
          spaceId,
          kind: 'page',
          title: 'Нормативы пожарной безопасности',
          contentMarkdown: 'См. приложенный скан регламента.',
          status: 'published',
          authorId: '00000000-0000-4000-8000-000000000010',
          createdAt: now,
          updatedAt: now,
          files: [{ fileId }],
          space: { id: spaceId, kind: 'corporate', projectId: null, archivedAt: null },
        },
        {
          id: draftId,
          spaceId,
          kind: 'page',
          title: 'Черновик с вложением',
          contentMarkdown: 'Секрет',
          status: 'draft',
          authorId: '00000000-0000-4000-8000-000000000010',
          createdAt: now,
          updatedAt: now,
          files: [{ fileId }],
          space: { id: spaceId, kind: 'corporate', projectId: null, archivedAt: null },
        },
      ])
      .mockResolvedValueOnce([
        {
          id: publishedId,
          spaceId,
          parentId: null,
          kind: 'page',
          title: 'Нормативы пожарной безопасности',
          status: 'published',
        },
      ]);

    const filesReader = { refs: vi.fn(async () => [{ id: fileId, name: 'СН-2.02.05.pdf' }]) };
    const fileTexts = {
      excerpts: vi.fn(async () => [
        { fileId, excerpt: 'Огнестойкость несущих конструкций REI 120' },
      ]),
    };

    const provider = new KbSearchSourceProvider(
      { kbPage: { findMany } } as never,
      filesReader as never,
      fileTexts as never,
    );
    const docs = await provider.loadByFile(fileId);

    expect(docs).toHaveLength(2);
    expect(docs[0]).toMatchObject({
      type: 'kb_page',
      id: publishedId,
      attachmentFileIds: [fileId],
    });
    expect('body' in docs[0]! && docs[0].body).toContain('СН-2.02.05.pdf');
    expect('keywords' in docs[0]! && docs[0].keywords).toContain(
      'Огнестойкость несущих конструкций REI 120',
    );
    expect(docs[1]).toEqual({
      type: 'kb_page',
      id: draftId,
      deleted: true,
      sourceUpdatedAt: now,
    });
  });
});
