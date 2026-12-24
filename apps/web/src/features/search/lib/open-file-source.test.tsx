// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FileViewResponse, SearchHit } from '@nodus/contracts';

const mocks = vi.hoisted(() => ({
  openCardViaBridge: vi.fn(),
  openProjectFolderViaBridge: vi.fn(),
  replaceTopMessengerCard: vi.fn(() => false),
  stageMessengerConversation: vi.fn(),
  stageMessengerThread: vi.fn(),
  navigate: vi.fn(),
  api: vi.fn(),
}));

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => mocks.navigate,
  useRouter: () => ({ navigate: mocks.navigate }),
}));
vi.mock('../../../shared/api-client.js', () => ({ api: mocks.api }));
vi.mock('../../../shared/lib/card-bridge.js', () => ({
  openCardViaBridge: mocks.openCardViaBridge,
  openProjectFolderViaBridge: mocks.openProjectFolderViaBridge,
  replaceTopMessengerCard: mocks.replaceTopMessengerCard,
}));
vi.mock('../../../shared/chat/messenger-nav.js', () => ({
  stageMessengerConversation: mocks.stageMessengerConversation,
  stageMessengerThread: mocks.stageMessengerThread,
}));

import { useViewerStore } from '../../../shared/files/viewer-store.js';
import { useJumpStore } from '../../../shared/chat/jump-store.js';
import { useSearchStore } from '../model/search-store.js';
import { useOpenFileSource, useOpenSearchHit } from './open-result.js';

const base = {
  score: 0.9,
  match: 'exact' as const,
  reasons: ['title'] as SearchHit['reasons'],
  sourceCreatedAt: '2026-11-10T09:00:00.000Z',
  snippet: '',
};

const makeFileHit = (
  id: string,
  contextType: 'letter' | 'task' | 'kb_page' | 'message' | null,
  contextId: string | null,
  extra?: { conversationId?: string | null; page?: number },
) =>
  ({
    ...base,
    type: 'file',
    id,
    title: 'Акт_КС-2.pdf',
    ...(extra?.page
      ? { matchSource: 'attachment_pdf', matchMeta: { page: extra.page, fileName: 'Акт_КС-2.pdf' } }
      : {}),
    meta: {
      ext: 'pdf',
      mime: 'application/pdf',
      size: 12345,
      contextType,
      contextId,
      contextLabel: 'Письмо Вх-2026/12',
      projectId: null,
      projectName: null,
      ...(extra?.conversationId !== undefined ? { conversationId: extra.conversationId } : {}),
    },
  }) as unknown as Extract<SearchHit, { type: 'file' }>;

describe('открытие файлов и источника файла из поиска (#1833)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useViewerStore.setState({ target: null });
    useJumpStore.setState({ target: null });
    useSearchStore.setState({ open: true, query: 'акт' });
  });

  it('запрашивает /files/:id/view с AbortSignal и открывает просмотрщик на initialPage', async () => {
    const fileId = '88888888-8888-4888-8888-888888888888';
    mocks.api.mockResolvedValueOnce({
      id: fileId,
      name: 'Акт_КС-2.pdf',
      mime: 'application/pdf',
      size: 12345,
      url: '/api/v1/files/signed-content?v=1',
      previewKind: 'pdf',
    });
    const { result } = renderHook(() => useOpenSearchHit());
    act(() =>
      result.current(
        makeFileHit(fileId, 'letter', '99999999-9999-4999-8999-999999999999', { page: 4 }),
      ),
    );
    await vi.waitFor(() => {
      expect(useViewerStore.getState().target).toMatchObject({
        fileId,
        name: 'Акт_КС-2.pdf',
        url: '/api/v1/files/signed-content?v=1',
        initialPage: 4,
      });
    });
    expect(mocks.api).toHaveBeenCalledWith(
      `/files/${fileId}/view`,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(useSearchStore.getState()).toMatchObject({ open: false, query: '' });
  });

  it('отменяет предыдущий in-flight запрос файла при быстром выборе другого файла', async () => {
    let resolveFirst!: (val: FileViewResponse) => void;
    const firstPromise = new Promise<FileViewResponse>((resolve) => {
      resolveFirst = resolve;
    });
    const signals: AbortSignal[] = [];
    mocks.api.mockImplementation((_url: string, opts?: { signal?: AbortSignal }) => {
      if (opts?.signal) signals.push(opts.signal);
      if (signals.length === 1) return firstPromise;
      return Promise.resolve({
        id: '22222222-2222-4222-8222-222222222222',
        name: 'Второй.pdf',
        mime: 'application/pdf',
        size: 100,
        url: '/second',
        previewKind: 'pdf',
      });
    });

    const { result } = renderHook(() => useOpenSearchHit(false));
    act(() => result.current(makeFileHit('11111111-1111-4111-8111-111111111111', 'task', 't1')));
    act(() => result.current(makeFileHit('22222222-2222-4222-8222-222222222222', 'task', 't2')));

    expect(signals[0]?.aborted).toBe(true);
    await vi.waitFor(() => {
      expect(useViewerStore.getState().target?.fileId).toBe('22222222-2222-4222-8222-222222222222');
    });

    // Запоздавший ответ первого файла игнорируется и не перезаписывает второй.
    await act(async () => {
      resolveFirst({
        id: '11111111-1111-4111-8111-111111111111',
        name: 'Первый.pdf',
        mime: 'application/pdf',
        size: 100,
        url: '/first',
        previewKind: 'pdf',
      });
      await Promise.resolve();
    });
    expect(useViewerStore.getState().target?.fileId).toBe('22222222-2222-4222-8222-222222222222');
  });

  it('useOpenFileSource открывает письмо, задачу, статью БЗ, сообщение и не закрывает поиск без conversationId', () => {
    const { result } = renderHook(() => useOpenFileSource());

    // Сообщение без conversationId не должно закрывать окно поиска.
    act(() => result.current(makeFileHit('f0', 'message', 'm0', { conversationId: null })));
    expect(useSearchStore.getState().open).toBe(true);
    expect(mocks.openCardViaBridge).not.toHaveBeenCalled();

    act(() => result.current(makeFileHit('f1', 'letter', '99999999-9999-4999-8999-999999999999')));
    expect(mocks.openCardViaBridge).toHaveBeenCalledWith({
      kind: 'letter',
      id: '99999999-9999-4999-8999-999999999999',
    });

    act(() => result.current(makeFileHit('f2', 'task', '77777777-7777-4777-8777-777777777777')));
    expect(mocks.openCardViaBridge).toHaveBeenCalledWith({
      kind: 'task',
      id: '77777777-7777-4777-8777-777777777777',
    });

    act(() => result.current(makeFileHit('f3', 'kb_page', '66666666-6666-4666-8666-666666666666')));
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: '/company/kb/pages/$pageId',
      params: { pageId: '66666666-6666-4666-8666-666666666666' },
    });

    act(() =>
      result.current(
        makeFileHit('f4', 'message', '55555555-5555-4555-8555-555555555555', {
          conversationId: '44444444-4444-4444-8444-444444444444',
        }),
      ),
    );
    expect(mocks.stageMessengerConversation).toHaveBeenCalledWith(
      '44444444-4444-4444-8444-444444444444',
    );
    expect(useJumpStore.getState().target).toMatchObject({
      conversationId: '44444444-4444-4444-8444-444444444444',
      messageId: '55555555-5555-4555-8555-555555555555',
    });

    mocks.openCardViaBridge.mockClear();
    act(() => result.current(makeFileHit('f5', null, null)));
    expect(mocks.openCardViaBridge).not.toHaveBeenCalled();
  });
});
