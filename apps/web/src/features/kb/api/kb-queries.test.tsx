// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { KbTreeResponse } from '@nodus/contracts';

// jsdom 30 на Windows зависает на XHR-загрузке FormData с File. Оставляем
// реальную сборку multipart в uploadKbPageFile и проверяем её контракт, а
// транспорт apiUpload (сам покрыт api-client.test.ts) подменяем fetch-ом к тому
// же MSW-маршруту без сериализации File в теле.
vi.mock('../../../shared/api-client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../shared/api-client.js')>();
  async function fakeUpload<T>(path: string, form: FormData): Promise<T> {
    const keys = [...form.keys()];
    if (keys.join(',') !== 'size,file') {
      throw new Error(`multipart order: ${keys.join(',')}`);
    }
    const size = form.get('size');
    const file = form.get('file');
    if (size !== '3' || !(file instanceof File) || file.name !== 'note.txt') {
      throw new Error('multipart fields');
    }
    const response = await fetch(`/api/v1${path}`, {
      method: 'POST',
      headers: { 'Idempotency-Key': crypto.randomUUID() },
    });
    if (!response.ok) {
      throw new actual.ApiError('INTERNAL_ERROR', `upload ${response.status}`, response.status);
    }
    return (await response.json()) as T;
  }
  return { ...actual, apiUpload: fakeUpload };
});

import '../../../shared/custom-fields/mocks/custom-fields-handlers.js';
import { MOCK_KB_GUIDE_SPACE_ID, resetMockKbStore } from '../../../shared/mocks/data/kb.js';
import { demoProjectRows } from '../../../shared/mocks/data/projects.js';
import { kbSpaceIconComponent, kbSpaceToneColor } from '../lib/kb-icons.js';
import {
  buildKbTree,
  collectKbAncestorIds,
  filterKbTreeItems,
  kbTreeWidthStorageKey,
  pickDefaultKbPageId,
  pickFirstKbPageInFolder,
} from '../lib/kb-tree-utils.js';
import { kbKeys } from './kb-keys.js';
import {
  useCreateKbPage,
  useCreateKbSpace,
  useKbPage,
  useKbPageFiles,
  useKbPageLifecycle,
  useKbRevision,
  useKbRevisions,
  useKbSpace,
  useKbSpaceSearch,
  useKbSpaces,
  useKbTree,
  useMoveKbPage,
  useProjectKb,
  useProjectKbLinks,
  useRestoreKbRevision,
  useToggleArchiveKbSpace,
  useUpdateKbPage,
  useUpdateKbSpace,
  useUpdateKbSpaceAccess,
} from './kb-queries.js';
import { kbHandlers } from './mocks/kb-handlers.js';

/**
 * Тесты TanStack Query хуков, HTTP-клиента, оптимистичных мутаций (DoD) и утилит дерева БЗ (#1208).
 */
const server = setupServer(...kbHandlers);

function makeWrapper() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  return { qc, wrapper };
}

describe('Хуки API, оптимистичные мутации и утилиты дерева модуля БЗ (#1208)', () => {
  beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
  afterEach(() => {
    server.resetHandlers();
    resetMockKbStore();
  });
  afterAll(() => server.close());

  it('утилиты дерева и иконок: сборка веток, предки, выбор первой статьи и цвета акцента', () => {
    const now = '2026-12-01T00:00:00.000Z';
    const items = [
      {
        id: 'f1',
        spaceId: 's',
        parentId: null,
        kind: 'folder' as const,
        title: 'Папка',
        status: 'published' as const,
        sortOrder: 0,
        isPinned: false,
        curatorId: null,
        version: 1,
        updatedAt: now,
      },
      {
        id: 'p1',
        spaceId: 's',
        parentId: 'f1',
        kind: 'page' as const,
        title: 'Первая',
        status: 'published' as const,
        sortOrder: 0,
        isPinned: false,
        curatorId: null,
        version: 1,
        updatedAt: now,
      },
      {
        id: 'p2',
        spaceId: 's',
        parentId: 'f1',
        kind: 'page' as const,
        title: 'Закреплена',
        status: 'published' as const,
        sortOrder: 1,
        isPinned: true,
        curatorId: null,
        version: 1,
        updatedAt: now,
      },
      {
        id: 'orphan',
        spaceId: 's',
        parentId: 'missing',
        kind: 'page' as const,
        title: 'Сирота',
        status: 'published' as const,
        sortOrder: 2,
        isPinned: false,
        curatorId: null,
        version: 1,
        updatedAt: now,
      },
    ];
    const branches = buildKbTree(items);
    expect(branches).toHaveLength(2);
    expect(branches[0]!.children.map((c) => c.item.id)).toEqual(['p1', 'p2']);
    expect([...collectKbAncestorIds(items, 'p1')]).toEqual(['f1']);
    expect(collectKbAncestorIds(items, null)).toEqual([]);
    expect(pickDefaultKbPageId(items)).toBe('p2');
    expect(pickDefaultKbPageId([])).toBeNull();
    expect(pickFirstKbPageInFolder(items, 'f1')).toBe('p1');
    expect(pickFirstKbPageInFolder(items, 'missing')).toBeNull();
    expect(
      filterKbTreeItems(items, { draftsOnly: false, pinnedOnly: true }).map((i) => i.id),
    ).toEqual(['f1', 'p2']);
    expect(kbTreeWidthStorageKey(false)).toBe('nodus-kb-tree-width-v1');
    expect(kbTreeWidthStorageKey(true)).toBe('nodus-kb-tree-width-embedded-v1');
    expect(kbSpaceIconComponent('book-open')).toBeTruthy();
    expect(kbSpaceToneColor(1)).toContain('var(--');
    expect(kbSpaceToneColor(99)).toContain('var(--');
  });

  it('оптимистичное обновление заголовка статьи применяется к дереву ДО ответа сервера и откатывается при ошибке (I4)', async () => {
    const pageId = '00000000-0000-4000-8000-00000000b102';
    const { qc, wrapper } = makeWrapper();

    const treeHook = renderHook(() => useKbTree(MOCK_KB_GUIDE_SPACE_ID), { wrapper });
    await waitFor(() => expect(treeHook.result.current.data?.items.length).toBeGreaterThan(0));

    let resolvePatch!: () => void;
    server.use(
      http.patch(`/api/v1/kb/pages/${pageId}`, async () => {
        await new Promise<void>((r) => {
          resolvePatch = r;
        });
        return HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'fail' }, { status: 500 });
      }),
    );

    const updateHook = renderHook(() => useUpdateKbPage(MOCK_KB_GUIDE_SPACE_ID), { wrapper });
    let pendingPromise!: Promise<unknown>;
    act(() => {
      pendingPromise = updateHook.result.current
        .mutateAsync({ pageId, input: { title: 'Оптимистичный заголовок' } })
        .catch(() => undefined);
    });

    // До ответа сервера дерево уже показывает новый заголовок!
    await waitFor(() => {
      const cached = qc.getQueryData<KbTreeResponse>(kbKeys.tree(MOCK_KB_GUIDE_SPACE_ID, false));
      expect(cached?.items.find((i) => i.id === pageId)?.title).toBe('Оптимистичный заголовок');
    });

    // После 500-й ошибки дерево откатывается к исходному заголовку.
    resolvePatch();
    await act(async () => {
      await pendingPromise;
    });
    const rolledBack = qc.getQueryData<KbTreeResponse>(kbKeys.tree(MOCK_KB_GUIDE_SPACE_ID, false));
    expect(rolledBack?.items.find((i) => i.id === pageId)?.title).toBe('Добро пожаловать в Nodus');
  });

  it('полный жизненный цикл пространств, проектов, статей, ревизий и вложений через хуки', async () => {
    const { qc, wrapper } = makeWrapper();
    const invalidateSpy = vi.spyOn(qc, 'invalidateQueries');
    const projectId = demoProjectRows.find(
      (p) => p.visibility === 'open' && p.status !== 'archived',
    )!.id;
    const pageId = '00000000-0000-4000-8000-00000000b102';

    const { result } = renderHook(
      () => ({
        spaces: useKbSpaces(),
        space: useKbSpace(MOCK_KB_GUIDE_SPACE_ID),
        page: useKbPage(pageId),
        search: useKbSpaceSearch(MOCK_KB_GUIDE_SPACE_ID, 'Nodus'),
        revisions: useKbRevisions(pageId),
        revision: useKbRevision(pageId, 1),
        projectKb: useProjectKb(projectId),
        createSpace: useCreateKbSpace(),
        updateSpace: useUpdateKbSpace(MOCK_KB_GUIDE_SPACE_ID),
        updateAccess: useUpdateKbSpaceAccess(MOCK_KB_GUIDE_SPACE_ID),
        toggleArchive: useToggleArchiveKbSpace(MOCK_KB_GUIDE_SPACE_ID),
        links: useProjectKbLinks(projectId),
        createPage: useCreateKbPage(MOCK_KB_GUIDE_SPACE_ID),
        updatePage: useUpdateKbPage(MOCK_KB_GUIDE_SPACE_ID, { silentConflict: true }),
        movePage: useMoveKbPage(MOCK_KB_GUIDE_SPACE_ID),
        lifecycle: useKbPageLifecycle(MOCK_KB_GUIDE_SPACE_ID),
        restoreRev: useRestoreKbRevision(pageId),
        files: useKbPageFiles(pageId),
      }),
      { wrapper },
    );

    await waitFor(() => {
      expect(result.current.spaces.data?.items.length).toBeGreaterThan(0);
      expect(result.current.space.data?.id).toBe(MOCK_KB_GUIDE_SPACE_ID);
      expect(result.current.page.data?.id).toBe(pageId);
      expect(result.current.search.data?.items.length).toBeGreaterThan(0);
      expect(result.current.revisions.data?.items.length).toBe(1);
      expect(result.current.revision.data?.version).toBe(1);
      expect(result.current.projectKb.data?.projectId).toBe(projectId);
    });

    // Создание, обновление, права, архив/восстановление базы и привязка к проекту.
    const createdSpace = await result.current.createSpace.mutateAsync({
      kind: 'corporate',
      name: 'База инженеров',
      description: 'Инструкции',
      icon: 'wrench',
      tone: 3,
      readMode: 'all',
      editMode: 'restricted',
      projectEditMode: 'participants',
    });
    expect(createdSpace.name).toBe('База инженеров');

    await result.current.updateSpace.mutateAsync({ description: 'Обновлено' });
    await result.current.updateAccess.mutateAsync({ readMode: 'all', editMode: 'all', rules: [] });
    await result.current.toggleArchive.mutateAsync(true);
    await result.current.toggleArchive.mutateAsync(false);
    await result.current.links.link.mutateAsync(createdSpace.id);
    await result.current.links.unlink.mutateAsync(createdSpace.id);

    // Статья: создание, обновление, перенос, архив, восстановление, удаление, ревизия, файлы.
    const createdPage = await result.current.createPage.mutateAsync({
      kind: 'page',
      title: 'Тестовая статья',
      contentMarkdown: '## Глава\nТекст',
      status: 'draft',
      isPinned: false,
    });
    await result.current.updatePage.mutateAsync({
      pageId: createdPage.id,
      input: { title: 'Тестовая v2', contentMarkdown: 'Новый текст', expectedVersion: 1 },
    });
    await result.current.movePage.mutateAsync({
      pageId: createdPage.id,
      input: { parentId: null, position: 0 },
    });
    await result.current.lifecycle.archive.mutateAsync(createdPage.id);
    await result.current.lifecycle.restore.mutateAsync(createdPage.id);
    await result.current.lifecycle.remove.mutateAsync(createdPage.id);
    invalidateSpy.mockClear();
    await result.current.restoreRev.mutateAsync(1);
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: kbKeys.pages() });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: kbKeys.tree(MOCK_KB_GUIDE_SPACE_ID, false),
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: kbKeys.tree(MOCK_KB_GUIDE_SPACE_ID, true),
    });

    server.use(
      http.post(`/api/v1/kb/pages/${pageId}/files`, () =>
        HttpResponse.json(
          {
            fileId: '00000000-0000-4000-8000-00000000f009',
            token: 'nodus-file://00000000-0000-4000-8000-00000000f009',
            name: 'note.txt',
            mime: 'text/plain',
            size: 3,
            url: '/api/v1/files/00000000-0000-4000-8000-00000000f009/content',
            createdAt: '2026-12-01T10:00:00.000Z',
          },
          { status: 201 },
        ),
      ),
    );
    const uploaded = await result.current.files.upload.mutateAsync({
      file: new File(['abc'], 'note.txt', { type: 'text/plain' }),
    });
    expect(uploaded.name).toBe('note.txt');
    await result.current.files.remove.mutateAsync(uploaded.fileId);
  });
});
