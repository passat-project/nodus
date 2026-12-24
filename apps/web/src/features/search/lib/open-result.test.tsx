// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SearchHit } from '@nodus/contracts';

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
vi.mock('../../../shared/api-client.js', () => ({
  api: mocks.api,
}));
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
const task = {
  ...base,
  type: 'task',
  id: '11111111-1111-4111-8111-111111111111',
  title: 'Согласовать смету',
  meta: { number: 1, projectId: null, projectName: null, deadline: null },
} as unknown as SearchHit;
const message = (threadRootId: string | null) =>
  ({
    ...base,
    type: 'message',
    id: '22222222-2222-4222-8222-222222222222',
    title: 'чат задачи ПП-1',
    meta: {
      conversationId: '33333333-3333-4333-8333-333333333333',
      messageId: '22222222-2222-4222-8222-222222222222',
      threadRootId,
      conversationLabel: 'чат задачи ПП-1',
      conversationType: 'task',
      taskNumber: 1,
      regNumber: null,
      seq: 5,
      authorName: 'Иван',
      createdAt: '2026-11-10T09:00:00.000Z',
    },
  }) as unknown as Extract<SearchHit, { type: 'message' }>;

beforeEach(() => {
  mocks.openCardViaBridge.mockReset();
  mocks.replaceTopMessengerCard.mockReset();
  mocks.replaceTopMessengerCard.mockReturnValue(false);
  mocks.stageMessengerConversation.mockReset();
  mocks.stageMessengerThread.mockReset();
  mocks.navigate.mockReset();
  mocks.api.mockReset();
  useViewerStore.setState({ target: null, returnFocus: null });
  useJumpStore.setState({ target: null });
  useSearchStore.setState({ open: true, query: 'смета' });
});

describe('открытие результата поиска (#952 Р12)', () => {
  it('задача открывается карточкой, окно поиска закрывается и чистит строку', () => {
    const { result } = renderHook(() => useOpenSearchHit());
    act(() => result.current(task));
    expect(mocks.openCardViaBridge).toHaveBeenCalledWith({
      kind: 'task',
      id: task.id,
    });
    expect(useSearchStore.getState()).toMatchObject({ open: false, query: '' });
  });

  it('сообщение: беседа, прыжок и тред-пристойка', () => {
    const { result } = renderHook(() => useOpenSearchHit());
    const hit = message('44444444-4444-4444-8444-444444444444');
    act(() => result.current(hit));
    const meta = hit.meta;
    expect(mocks.stageMessengerConversation).toHaveBeenCalledWith(meta.conversationId);
    expect(mocks.stageMessengerThread).toHaveBeenCalledWith(
      meta.conversationId,
      '44444444-4444-4444-8444-444444444444',
    );
    expect(useJumpStore.getState().target).toMatchObject({
      conversationId: meta.conversationId,
      messageId: meta.messageId,
      threadRootId: '44444444-4444-4444-8444-444444444444',
    });
    expect(mocks.openCardViaBridge).toHaveBeenCalledWith({
      kind: 'messenger',
      id: meta.conversationId,
    });
  });

  it('сообщение основной ленты сбрасывает тред (threadRootId=null) при открытии новой карточки (#1264)', () => {
    const { result } = renderHook(() => useOpenSearchHit());
    const hit = message(null);
    act(() => result.current(hit));
    expect(mocks.stageMessengerConversation).toHaveBeenCalledTimes(1);
    expect(mocks.replaceTopMessengerCard).toHaveBeenCalledWith({
      conversationId: hit.meta.conversationId,
      threadRootId: null,
    });
    expect(mocks.stageMessengerThread).toHaveBeenCalledWith(hit.meta.conversationId, null);
    expect(mocks.openCardViaBridge).toHaveBeenCalledWith({
      kind: 'messenger',
      id: hit.meta.conversationId,
    });
    expect(useJumpStore.getState().target?.threadRootId).toBeNull();
  });

  it('при уже открытом мессенджере подменяет верхнюю карточку через replaceTopMessengerCard (#1264)', () => {
    mocks.replaceTopMessengerCard.mockReturnValue(true);
    const { result } = renderHook(() => useOpenSearchHit());
    const hit = message('44444444-4444-4444-8444-444444444444');
    act(() => result.current(hit));
    expect(mocks.stageMessengerConversation).toHaveBeenCalledWith(hit.meta.conversationId);
    expect(mocks.replaceTopMessengerCard).toHaveBeenCalledWith({
      conversationId: hit.meta.conversationId,
      threadRootId: '44444444-4444-4444-8444-444444444444',
    });
    expect(mocks.openCardViaBridge).not.toHaveBeenCalled();
    expect(mocks.stageMessengerThread).not.toHaveBeenCalled();
  });

  it('письмо/проект/сотрудник открываются своими карточками', () => {
    const { result } = renderHook(() => useOpenSearchHit());
    for (const kind of ['letter', 'project', 'employee'] as const) {
      mocks.openCardViaBridge.mockReset();
      act(() =>
        result.current({
          ...base,
          type: kind,
          id: '55555555-5555-4555-8555-555555555555',
          title: kind,
          meta: {},
        } as unknown as SearchHit),
      );
      expect(mocks.openCardViaBridge).toHaveBeenCalledWith({
        kind,
        id: '55555555-5555-4555-8555-555555555555',
      });
    }
  });

  it('статья базы знаний открывается переходом на маршрут /company/kb/pages/$pageId (#1208, #1239)', () => {
    const { result } = renderHook(() => useOpenSearchHit());
    act(() =>
      result.current({
        ...base,
        type: 'kb_page',
        id: '66666666-6666-4666-8666-666666666666',
        title: 'Добро пожаловать в Nodus',
        meta: {
          spaceId: '77777777-7777-4777-8777-777777777777',
          spaceName: 'Руководство по Nodus',
          spaceKind: 'corporate',
          pathLabel: 'Начало работы',
          updatedAt: '2026-11-10T09:00:00.000Z',
        },
      } as unknown as SearchHit),
    );
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: '/company/kb/pages/$pageId',
      params: { pageId: '66666666-6666-4666-8666-666666666666' },
    });
    expect(useSearchStore.getState()).toMatchObject({ open: false, query: '' });
  });

  it('статья БЗ с matchMeta.headingSlug передаёт hash якоря главы (#1253)', () => {
    const { result } = renderHook(() => useOpenSearchHit());
    act(() =>
      result.current({
        ...base,
        type: 'kb_page',
        id: '66666666-6666-4666-8666-666666666666',
        title: 'Пожарная безопасность',
        matchSource: 'kb_section',
        matchMeta: { headingSlug: 'evakuatsiya', headingTitle: 'Эвакуация' },
        meta: {
          spaceId: '77777777-7777-4777-8777-777777777777',
          spaceName: 'Нормы',
          spaceKind: 'corporate',
          pathLabel: 'СНиП',
        },
      } as unknown as SearchHit),
    );
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: '/company/kb/pages/$pageId',
      params: { pageId: '66666666-6666-4666-8666-666666666666' },
      hash: 'evakuatsiya',
    });
  });

  it('файл запрашивает /files/:id/view и открывает встроенный просмотрщик с initialPage (#1833)', async () => {
    const fileId = '88888888-8888-4888-8888-888888888888';
    mocks.api.mockResolvedValueOnce({
      id: fileId,
      name: 'Акт_КС-2.pdf',
      mime: 'application/pdf',
      size: 12345,
      url: '/api/v1/files/signed-content',
      previewKind: 'pdf',
    });
    const { result } = renderHook(() => useOpenSearchHit());
    act(() =>
      result.current({
        ...base,
        type: 'file',
        id: fileId,
        title: 'Акт_КС-2.pdf',
        matchSource: 'attachment_pdf',
        matchMeta: { page: 4, fileName: 'Акт_КС-2.pdf' },
        meta: {
          ext: 'pdf',
          mime: 'application/pdf',
          size: 12345,
          contextType: 'letter',
          contextId: '99999999-9999-4999-8999-999999999999',
          contextLabel: 'Письма: Вх-2026/12',
          projectId: null,
          projectName: null,
        },
      } as unknown as SearchHit),
    );
    await vi.waitFor(() => {
      expect(useViewerStore.getState().target).toMatchObject({
        fileId,
        name: 'Акт_КС-2.pdf',
        url: '/api/v1/files/signed-content',
        initialPage: 4,
      });
    });
    expect(mocks.api).toHaveBeenCalledWith(`/files/${fileId}/view`);
    expect(useSearchStore.getState()).toMatchObject({ open: false, query: '' });
  });

  it('useOpenFileSource открывает родительское письмо, задачу, статью БЗ и сообщение файла (#1833)', () => {
    const { result } = renderHook(() => useOpenFileSource());
    const makeFileHit = (
      contextType: 'letter' | 'task' | 'kb_page' | 'message' | null,
      contextId: string | null,
      extra?: { conversationId?: string | null; spaceId?: string | null },
    ) =>
      ({
        ...base,
        type: 'file',
        id: '88888888-8888-4888-8888-888888888888',
        title: 'Акт_КС-2.pdf',
        meta: {
          ext: 'pdf',
          mime: 'application/pdf',
          size: 12345,
          contextType,
          contextId,
          contextLabel: 'Контекст',
          projectId: null,
          projectName: null,
          ...extra,
        },
      }) as unknown as Extract<SearchHit, { type: 'file' }>;

    act(() => result.current(makeFileHit('letter', '99999999-9999-4999-8999-999999999999')));
    expect(mocks.openCardViaBridge).toHaveBeenCalledWith({
      kind: 'letter',
      id: '99999999-9999-4999-8999-999999999999',
    });

    act(() => result.current(makeFileHit('task', '77777777-7777-4777-8777-777777777777')));
    expect(mocks.openCardViaBridge).toHaveBeenCalledWith({
      kind: 'task',
      id: '77777777-7777-4777-8777-777777777777',
    });

    act(() => result.current(makeFileHit('kb_page', '66666666-6666-4666-8666-666666666666')));
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: '/company/kb/pages/$pageId',
      params: { pageId: '66666666-6666-4666-8666-666666666666' },
    });

    act(() =>
      result.current(
        makeFileHit('message', '55555555-5555-4555-8555-555555555555', {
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
    act(() => result.current(makeFileHit(null, null)));
    expect(mocks.openCardViaBridge).not.toHaveBeenCalled();
  });
});
