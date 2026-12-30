// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

interface BodyProps {
  onSelectConversation: (id: string, type?: string) => void;
  onOpenConversation: (id: string, threadRootId: string | null) => void;
  onBackToList: () => void;
  onTabChange: (tab: string) => void;
  onOpenThread: (rootId: string) => void;
  onCloseThread: () => void;
  selectedProjectId?: string | null;
  initialProjectId?: string | null;
  onDesktopSelectProject?: (projectId: string) => void;
  onSelectProjectId?: (projectId: string | null) => void;
}

const h = vi.hoisted(() => ({
  navigate: vi.fn(),
  search: {} as Record<string, unknown>,
  conversation: undefined as { id: string; type: string } | undefined,
  cache: {} as Record<string, { type: string }>,
  bodyProps: undefined as unknown as BodyProps,
  tabs: [] as string[],
  jump: vi.fn(),
  mobile: false,
}));

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => h.navigate,
  useParams: () => ({ conversationId: 'c-task' }),
  useSearch: () => h.search,
}));
vi.mock('../../../shared/chat/chat-queries.js', () => ({
  useConversationById: () => h.conversation,
  cachedConversation: (_client: unknown, id: string) => h.cache[id],
}));
vi.mock('../../../shared/chat/conversations.js', () => ({
  conversationTitle: () => 'Задача №1',
}));
vi.mock('../../../shared/chat/jump-store.js', () => ({ requestMessageJump: h.jump }));
vi.mock('../../../shared/desktop/desktop-bridge.js', () => ({ isDesktopShell: () => false }));
vi.mock('../../../shared/lib/tab-bridge.js', () => ({ setPortalTabTitle: vi.fn() }));
vi.mock('../../../shared/lib/use-mobile.js', () => ({
  useIsMobile: () => h.mobile,
  isMobileViewport: () => h.mobile,
}));
vi.mock('../components/messenger-body.js', () => ({
  MessengerBody: (props: BodyProps & { tab: string }) => {
    h.tabs.push(props.tab);
    h.bodyProps = props;
    return null;
  },
}));

import { ChatPage } from './chat-page.js';

/** #1062: вкладка страницы /chat — по типу беседы без `?tab=`, адрес
 *  нормализуется; явный ?tab= (ручной выбор) главнее. */

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ChatPage />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  h.navigate.mockReset();
  h.jump.mockReset();
  h.search = {};
  h.conversation = undefined;
  h.cache = {};
  h.tabs.length = 0;
  h.mobile = false;
  window.history.replaceState({}, '', window.location.href);
});

describe('ChatPage — вкладка по типу беседы (#1062)', () => {
  it('deep-link на чат задачи без ?tab: вкладка «Проекты», адрес нормализован (#1510)', async () => {
    h.conversation = { id: 'c-task', type: 'task' };
    mount();

    expect(h.tabs.at(-1)).toBe('projects');
    await waitFor(() => expect(h.navigate).toHaveBeenCalledTimes(1));
    const call = h.navigate.mock.calls[0]![0] as {
      replace?: boolean;
      search: (prev: Record<string, unknown>) => Record<string, unknown>;
    };
    expect(call.replace).toBe(true);
    // Прочие параметры (стек карточек) сохраняются.
    expect(call.search({ cards: 'messenger:c-task' })).toEqual({
      cards: 'messenger:c-task',
      tab: 'projects',
    });
  });

  it('явный ?tab= главнее типа: ручной выбор не перебивается', () => {
    h.search = { tab: 'chats' };
    h.conversation = { id: 'c-task', type: 'task' };
    mount();

    expect(h.tabs.at(-1)).toBe('chats');
    expect(h.navigate).not.toHaveBeenCalled();
  });

  it('личная беседа: «Чаты», адрес не трогаем', () => {
    h.conversation = { id: 'c-task', type: 'direct' };
    mount();

    expect(h.tabs.at(-1)).toBe('chats');
    expect(h.navigate).not.toHaveBeenCalled();
  });

  it('выбор беседы из списка: вкладка — по её типу, тред старой беседы снят', () => {
    h.search = { tab: 'chats' };
    h.conversation = { id: 'c-task', type: 'task' };
    mount();
    h.navigate.mockClear();

    act(() => h.bodyProps.onSelectConversation('c-next', 'letter'));
    const call = h.navigate.mock.calls[0]![0] as {
      search: (prev: Record<string, unknown>) => Record<string, unknown>;
    };
    // `cards` (стек карточек) живёт, `thread`/старый `tab` — нет.
    expect(
      call.search({ cards: 'messenger:c-next', thread: 'old', tab: 'chats', message: 'm-1' }),
    ).toEqual({
      cards: 'messenger:c-next',
      tab: 'projects',
    });

    act(() => h.bodyProps.onSelectConversation('c-direct', 'direct'));
    const direct = h.navigate.mock.calls[1]![0] as {
      search: (prev: Record<string, unknown>) => Record<string, unknown>;
    };
    expect(direct.search({ cards: 'x', tab: 'tasks' })).toEqual({ cards: 'x' });
  });

  it('deep-link ?message= (#863): прыжок к сообщению, параметр снимается', async () => {
    const MESSAGE = '60000000-0000-4000-8000-000000000001';
    h.search = { message: MESSAGE };
    h.conversation = { id: 'c-task', type: 'direct' };
    mount();

    expect(h.jump).toHaveBeenCalledWith('c-task', MESSAGE, null);
    await waitFor(() => expect(h.navigate).toHaveBeenCalled());
    const call = h.navigate.mock.calls.at(-1)![0] as {
      replace?: boolean;
      search: (prev: Record<string, unknown>) => Record<string, unknown>;
    };
    expect(call.replace).toBe(true);
    expect(call.search({ cards: 'x', message: MESSAGE })).toEqual({
      cards: 'x',
      message: undefined,
    });
  });

  it('внутренний переход (пересылка/цитата): вкладка типа цели и её тред', () => {
    h.search = { tab: 'chats' };
    h.cache = { 'c-letter': { type: 'letter' } };
    mount();
    h.navigate.mockClear();

    act(() => h.bodyProps.onOpenConversation('c-letter', 'root-1'));
    const call = h.navigate.mock.calls[0]![0] as {
      search: (prev: Record<string, unknown>) => Record<string, unknown>;
    };
    expect(call.search({ cards: 'messenger:x', tab: 'chats', message: 'm-1' })).toEqual({
      cards: 'messenger:x',
      tab: 'projects',
      thread: 'root-1',
    });

    // Тип цели ещё не разрешён: `tab` снимается, страница выведет его сама.
    act(() => h.bodyProps.onOpenConversation('c-unknown', 'root-2'));
    const unknown = h.navigate.mock.calls[1]![0] as {
      search: (prev: Record<string, unknown>) => Record<string, unknown>;
    };
    expect(unknown.search({ cards: 'x', tab: 'chats' })).toEqual({
      cards: 'x',
      thread: 'root-2',
    });
  });

  it('мобильный режим (#1619): вкладки через replace, чат/тред/проект пушатся и откатываются через history.back', () => {
    h.mobile = true;
    h.search = { tab: 'projects', project: 'p-1' };
    h.conversation = { id: 'c-task', type: 'direct' };
    const backSpy = vi.spyOn(window.history, 'back').mockImplementation(() => {});
    mount();
    h.navigate.mockClear();

    expect(h.bodyProps.selectedProjectId).toBe('p-1');

    // Выбор проекта — push с nodusMobileProject и снятым nodusExitGuard.
    act(() => h.bodyProps.onSelectProjectId?.('p-2'));
    const openProj = h.navigate.mock.calls.at(-1)![0] as {
      search: (p: Record<string, unknown>) => Record<string, unknown>;
      state: (p: Record<string, unknown>) => Record<string, unknown>;
    };
    expect(openProj.search({ cards: 'x', thread: 't1' })).toEqual({
      cards: 'x',
      tab: 'projects',
      project: 'p-2',
      thread: undefined,
    });
    expect(openProj.state({ nodusExitGuard: true })).toEqual({ nodusMobileProject: true });

    // Закрытие проекта с флагом nodusMobileProject -> history.back(); с вложенным drill -> history.go(-(1+depth)); без него -> replace.
    const goSpy = vi.spyOn(window.history, 'go').mockImplementation(() => {});
    window.history.replaceState({ nodusMobileProject: true }, '', window.location.href);
    act(() => h.bodyProps.onSelectProjectId?.(null));
    expect(backSpy).toHaveBeenCalledTimes(1);

    window.history.replaceState(
      { nodusMobileProject: true, nodusProjectDrill: true, nodusProjectDrillDepth: 2 },
      '',
      window.location.href,
    );
    act(() => h.bodyProps.onSelectProjectId?.(null));
    expect(goSpy).toHaveBeenCalledWith(-3);

    window.history.replaceState({}, '', window.location.href);
    act(() => h.bodyProps.onSelectProjectId?.(null));
    expect(h.navigate.mock.calls.at(-1)![0]).toEqual(expect.objectContaining({ replace: true }));
    goSpy.mockRestore();

    // Смена вкладки на мобильном всегда replace: true и сбрасывает project.
    act(() => h.bodyProps.onTabChange('projects'));
    const tabCall = h.navigate.mock.calls.at(-1)![0] as {
      replace?: boolean;
      search: (p: Record<string, unknown>) => Record<string, unknown>;
    };
    expect(tabCall.replace).toBe(true);
    expect(tabCall.search({ project: 'p-1', thread: 't1' })).toEqual({
      tab: 'projects',
      project: undefined,
      thread: undefined,
    });

    // Открытие беседы очищает унаследованные флаги оверлея/треда/проекта.
    act(() => h.bodyProps.onSelectConversation('c-2', 'direct'));
    const selState = (
      h.navigate.mock.calls.at(-1)![0] as {
        state: (p: Record<string, unknown>) => Record<string, unknown>;
      }
    ).state({
      nodusExitGuard: true,
      nodusOverlay: true,
      nodusOverlayDepth: 1,
      nodusMobileThread: true,
      nodusProjectDrill: true,
    });
    expect(selState).toEqual({ nodusMobileChat: true });

    act(() => h.bodyProps.onOpenConversation('c-3', 'r-1'));
    const openConvState = (
      h.navigate.mock.calls.at(-1)![0] as {
        state: (p: Record<string, unknown>) => Record<string, unknown>;
      }
    ).state({ nodusExitGuard: true });
    expect(openConvState).toEqual({ nodusMobileChat: true });

    window.history.replaceState({ nodusMobileChat: true }, '', window.location.href);
    act(() => h.bodyProps.onBackToList());
    expect(backSpy).toHaveBeenCalledTimes(2);

    // Если в проектном пространстве по /chat/<id> открыты слои drill, ← откатывает 1 + drillDepth.
    const backGoSpy = vi.spyOn(window.history, 'go').mockImplementation(() => {});
    window.history.replaceState(
      { nodusMobileChat: true, nodusProjectDrill: true, nodusProjectDrillDepth: 2 },
      '',
      window.location.href,
    );
    act(() => h.bodyProps.onBackToList());
    expect(backGoSpy).toHaveBeenCalledWith(-3);
    backGoSpy.mockRestore();

    window.history.replaceState({}, '', window.location.href);
    act(() => h.bodyProps.onBackToList());
    expect(h.navigate.mock.calls.at(-1)![0]).toEqual(expect.objectContaining({ replace: true }));

    act(() => h.bodyProps.onOpenThread('r-9'));
    const threadState = (
      h.navigate.mock.calls.at(-1)![0] as {
        state: (p: Record<string, unknown>) => Record<string, unknown>;
      }
    ).state({ nodusExitGuard: true });
    expect(threadState).toEqual({ nodusMobileThread: true });

    window.history.replaceState({ nodusMobileThread: true }, '', window.location.href);
    act(() => h.bodyProps.onCloseThread());
    expect(backSpy).toHaveBeenCalledTimes(3);

    window.history.replaceState({ nodusMobileChat: true }, '', window.location.href);
    act(() => h.bodyProps.onCloseThread());
    const closeThreadFallback = h.navigate.mock.calls.at(-1)![0] as {
      replace?: boolean;
      state?: (p: Record<string, unknown>) => Record<string, unknown>;
    };
    expect(closeThreadFallback.replace).toBe(true);
    expect(closeThreadFallback.state?.({ nodusMobileChat: true })).toEqual({
      nodusMobileChat: true,
    });

    backSpy.mockRestore();
  });

  it('десктоп: ручной выбор другого проекта очищает устаревший conversationId в URL (#2052)', () => {
    h.search = { tab: 'projects' };
    h.conversation = { id: 'c-task', type: 'task' };
    mount();
    h.navigate.mockClear();

    act(() => h.bodyProps.onDesktopSelectProject?.('p-miory'));
    expect(h.navigate).toHaveBeenCalledTimes(1);
    const call = h.navigate.mock.calls[0]![0] as {
      to: string;
      replace?: boolean;
      search: (prev: Record<string, unknown>) => Record<string, unknown>;
    };
    expect(call.to).toBe('/chat');
    expect(call.replace).toBe(true);
    expect(call.search({ tab: 'projects', thread: 't-1', message: 'm-1', cards: 'x' })).toEqual({
      tab: 'projects',
      project: 'p-miory',
      thread: undefined,
      message: undefined,
      cards: 'x',
    });
  });
});
