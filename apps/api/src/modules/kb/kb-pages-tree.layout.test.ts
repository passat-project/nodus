import { describe, expect, it, vi } from 'vitest';

import { KbPagesTreeService } from './kb-pages-tree.service.js';

describe('KbPagesTreeService.searchInSpace — автосмена раскладки (#1807)', () => {
  it('делает fallback при 0 совпадений и строит сниппет по переключённому запросу', async () => {
    const pageId = '00000000-0000-4000-8000-000000000101';
    const spaceId = '00000000-0000-4000-8000-000000000201';
    const repository = {
      listTree: vi.fn(async () => [
        {
          id: pageId,
          parentId: null,
          title: 'Портал Nodus',
          status: 'published',
          authorId: 'u1',
          sortOrder: 0,
          updatedAt: new Date('2026-12-01T10:00:00Z'),
        },
      ]),
      searchInSpace: vi.fn(async (_sid: string, q: string) =>
        q === 'nodus'
          ? [
              {
                id: pageId,
                title: 'Портал Nodus',
                status: 'published',
                contentMarkdown: 'Документация по порталу nodus и его модулям.',
                updatedAt: new Date('2026-12-01T10:00:00Z'),
              },
            ]
          : [],
      ),
    };
    const accessRepo = {
      findSpaceForAccess: vi.fn(async () => ({ id: spaceId, kind: 'corporate' })),
    };
    const access = {
      resolveSpaceAccess: vi.fn(async () => ({ canRead: true, canEdit: true })),
      assertSpaceReadable: vi.fn(),
      canReadPage: vi.fn(() => true),
    };

    const service = new KbPagesTreeService(
      repository as never,
      accessRepo as never,
      {} as never,
      access as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const res = await service.searchInSpace({ id: 'u1', permissions: [] }, spaceId, {
      q: 'тщвгы',
      limit: 20,
    });

    expect(repository.searchInSpace).toHaveBeenCalledTimes(2);
    expect(repository.searchInSpace).toHaveBeenNthCalledWith(1, spaceId, 'тщвгы', true, 'u1', 20);
    expect(repository.searchInSpace).toHaveBeenNthCalledWith(2, spaceId, 'nodus', true, 'u1', 20);
    expect(res.items).toHaveLength(1);
    expect(res.items[0]?.snippet.toLowerCase()).toContain('nodus');
  });

  it('запускает searchInSpace и listTree параллельно на успешном запросе без лишнего fallback', async () => {
    const pageId = '00000000-0000-4000-8000-000000000101';
    const spaceId = '00000000-0000-4000-8000-000000000201';
    let releaseTree!: () => void;
    const treeReady = new Promise<void>((resolve) => {
      releaseTree = resolve;
    });
    const repository = {
      listTree: vi.fn(async () => {
        await treeReady;
        return [
          {
            id: pageId,
            parentId: null,
            title: 'Портал Nodus',
            status: 'published',
            authorId: 'u1',
            sortOrder: 0,
            updatedAt: new Date('2026-12-01T10:00:00Z'),
          },
        ];
      }),
      searchInSpace: vi.fn(async () => [
        {
          id: pageId,
          title: 'Портал Nodus',
          status: 'published',
          contentMarkdown: 'Документация по порталу nodus.',
          updatedAt: new Date('2026-12-01T10:00:00Z'),
        },
      ]),
    };
    const accessRepo = {
      findSpaceForAccess: vi.fn(async () => ({ id: spaceId, kind: 'corporate' })),
    };
    const access = {
      resolveSpaceAccess: vi.fn(async () => ({ canRead: true, canEdit: true })),
      assertSpaceReadable: vi.fn(),
      canReadPage: vi.fn(() => true),
    };

    const service = new KbPagesTreeService(
      repository as never,
      accessRepo as never,
      {} as never,
      access as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const pending = service.searchInSpace({ id: 'u1', permissions: [] }, spaceId, {
      q: 'nodus',
      limit: 20,
    });
    // Даём microtask-циклу дойти до Promise.all: searchInSpace должен стартовать до завершения listTree.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(repository.listTree).toHaveBeenCalledTimes(1);
    expect(repository.searchInSpace).toHaveBeenCalledTimes(1);
    releaseTree();

    const res = await pending;
    expect(res.items).toHaveLength(1);
    expect(repository.searchInSpace).toHaveBeenCalledTimes(1);
  });
});
