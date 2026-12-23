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
});
