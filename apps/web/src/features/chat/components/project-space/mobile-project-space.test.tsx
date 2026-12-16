// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EMPTY_UNREAD_BUCKETS,
  type ConversationListItem,
  type ProjectFeedCard,
  type ProjectMessengerItem,
} from '@nodus/contracts';

const h = vi.hoisted(() => ({
  mobile: true,
}));

vi.mock('../../../../shared/lib/use-mobile.js', () => ({
  useIsMobile: () => h.mobile,
  isMobileViewport: () => h.mobile,
}));
vi.mock('../../../../shared/chat/channel-view.js', () => ({
  ChannelView: ({ conversationId }: { conversationId: string }) => (
    <div data-testid="channel-view">{conversationId}</div>
  ),
}));
vi.mock('../../../../shared/chat/conversation-pane.js', () => ({
  ConversationPane: ({ conversationId }: { conversationId: string }) => (
    <div data-testid="conv-pane">{conversationId}</div>
  ),
}));
vi.mock('./project-discussion-body.js', () => ({
  ProjectDiscussionBody: ({ card, onClose }: { card: ProjectFeedCard; onClose: () => void }) => (
    <div data-testid="feed-discussion">
      <span>{card.title}</span>
      <button type="button" onClick={onClose}>
        back-to-feed
      </button>
    </div>
  ),
}));
vi.mock('./project-feed.js', () => ({
  ProjectFeed: ({ onOpenDiscussion }: { onOpenDiscussion: (card: ProjectFeedCard) => void }) => (
    <div data-testid="project-feed">
      <button
        type="button"
        onClick={() =>
          onOpenDiscussion({
            id: 'card-1',
            kind: 'task',
            title: 'Срочный вопрос по фундаменту',
            conversationId: 'conv-task-1',
          } as ProjectFeedCard)
        }
      >
        open-card
      </button>
    </div>
  ),
}));
vi.mock('./project-folders-tab.js', () => ({
  ProjectFoldersTab: () => <div data-testid="folders-tab" />,
}));
vi.mock('./project-entity-conversations-tab.js', () => ({
  ProjectEntityConversationsTab: ({ kind }: { kind: string }) => (
    <div data-testid={`entity-tab-${kind}`} />
  ),
}));
vi.mock('../../../../shared/ui/entity-card/mobile-tab-pager.js', () => ({
  MobileTabPager: ({
    tabs,
    activeId,
    keepMounted,
    onTabChange,
    renderPanel,
  }: {
    tabs: readonly { id: string; label: string }[];
    activeId: string;
    keepMounted?: boolean;
    onTabChange: (id: string) => void;
    renderPanel: (id: string) => ReactNode;
  }) => (
    <div data-testid="mobile-tab-pager" data-keep-mounted={String(keepMounted)}>
      <div role="tablist">
        {tabs.map((tab) => (
          <button key={tab.id} type="button" role="tab" onClick={() => onTabChange(tab.id)}>
            {tab.label}
          </button>
        ))}
      </div>
      <div>{renderPanel(activeId)}</div>
    </div>
  ),
}));

import { attachMobileHistory } from '../../../../app/shell/mobile-history-stack.js';
import { useMessengerProjectSelection } from '../messenger-project-selection.js';
import { MobileProjectSpaceBody } from './mobile-project-space-body.js';
import { useProjectSpaceMobileHistory } from './use-project-space-mobile-history.js';

const projectItem: ProjectMessengerItem = {
  id: 'proj-1',
  name: 'ЖК Минск-Мир',
  code: 'ММ-1',
  color: 'blue',
  closed: false,
  hasFolders: true,
  hasLetters: true,
  membersCount: 12,
  pinned: false,
  muted: false,
  unread: { ...EMPTY_UNREAD_BUCKETS },
  lastActivityAt: null,
  lastPreview: null,
};

function createFakeHistory() {
  type Entry = { href: string; state: Record<string, unknown> };
  type Sub = (arg: { location: Entry; action: { type: string } }) => void;
  const subs = new Set<Sub>();
  const stack: Entry[] = [{ href: '/chat?tab=projects&project=proj-1', state: {} }];
  return {
    get location() {
      return stack[stack.length - 1]!;
    },
    get depth() {
      return stack.length;
    },
    push: vi.fn((href: string, state: Record<string, unknown> = {}) => {
      const next = { href, state };
      stack.push(next);
      subs.forEach((fn) => fn({ location: next, action: { type: 'PUSH' } }));
    }),
    flush: vi.fn(),
    back: vi.fn(() => {
      if (stack.length > 1) stack.pop();
      const loc = stack[stack.length - 1]!;
      subs.forEach((fn) => fn({ location: loc, action: { type: 'BACK' } }));
    }),
    go: vi.fn((delta: number) => {
      if (delta < 0) {
        const steps = Math.min(stack.length - 1, Math.abs(delta));
        for (let i = 0; i < steps; i += 1) stack.pop();
      }
      const loc = stack[stack.length - 1]!;
      subs.forEach((fn) => fn({ location: loc, action: { type: 'GO' } }));
    }),
    subscribe: (fn: Sub) => {
      subs.add(fn);
      return () => subs.delete(fn);
    },
  };
}

describe('Мобильная вкладка «Проекты» и пространство проекта (#1619)', () => {
  beforeEach(() => {
    h.mobile = true;
  });

  afterEach(cleanup);

  it('не залипает на старом проекте при свайпе из «Чатов» в «Проекты» после чата задачи', () => {
    const taskConv = {
      id: 'conv-task-1',
      type: 'task',
      project: { id: 'proj-1', name: 'ЖК Минск-Мир', color: 'blue' },
    } as unknown as ConversationListItem;

    // 1. Пользователь на вкладке «Чаты» открыл беседу задачи, привязанную к проекту.
    const { result, rerender } = renderHook(
      ({ tab, conversationId, active }) =>
        useMessengerProjectSelection({
          tab,
          conversationId,
          threadRootId: null,
          active,
          projectItems: [projectItem],
          projectsLoading: false,
          isFiltered: false,
          isMobile: true,
        }),
      {
        initialProps: {
          tab: 'chats',
          conversationId: 'conv-task-1' as string | undefined,
          active: taskConv as ConversationListItem | null,
        },
      },
    );

    // 2. Вернулся в список чатов и свайпнул на вкладку «Проекты» — должен быть СПИСОК проектов (activeProject === null).
    rerender({ tab: 'chats', conversationId: undefined, active: null });
    rerender({ tab: 'projects', conversationId: undefined, active: null });
    expect(result.current.activeProject).toBeNull();

    // 3. Явно выбрал проект -> activeProject открылся; ушёл обратно в «Чаты» и снова в «Проекты» -> снова список.
    act(() => result.current.selectProject(projectItem));
    expect(result.current.activeProject?.id).toBe('proj-1');

    rerender({ tab: 'chats', conversationId: undefined, active: null });
    rerender({ tab: 'projects', conversationId: undefined, active: null });
    expect(result.current.activeProject).toBeNull();
  });

  it('MobileProjectSpaceBody рендерит «Ленту» в MobileTabPager без keepMounted и скрывает вкладки при открытии обсуждения', () => {
    const onTabChange = vi.fn();
    const onOpenFeedCard = vi.fn();
    const onCloseFeedDiscussion = vi.fn();
    const tabs = [
      { id: 'feed', label: 'Лента', icon: null },
      { id: 'channel', label: 'Канал', icon: null },
      { id: 'general', label: 'Общий чат', icon: null },
    ];
    const makeProps = (
      overrides?: Partial<Parameters<typeof MobileProjectSpaceBody>[0]>,
    ): Parameters<typeof MobileProjectSpaceBody>[0] => ({
      project: projectItem,
      tabs,
      activeTab: 'feed',
      activeFeedCard: null,
      channelThreadId: null,
      subTarget: null,
      onTabChange,
      onToggleFeedCard: vi.fn(),
      onOpenFeedCard,
      onCloseFeedDiscussion,
      onChannelThreadChange: vi.fn(),
      ...overrides,
    });

    const { rerender } = render(<MobileProjectSpaceBody {...makeProps()} />);

    expect(screen.getByTestId('mobile-tab-pager').getAttribute('data-keep-mounted')).toBe('false');
    expect(screen.getByTestId('project-feed')).toBeTruthy();

    fireEvent.click(screen.getByText('open-card'));
    expect(onOpenFeedCard).toHaveBeenCalledTimes(1);

    // При открытой карточке ленты полоса подвкладок скрывается и виден чат обсуждения.
    rerender(
      <MobileProjectSpaceBody
        {...makeProps({ activeFeedCard: onOpenFeedCard.mock.calls[0]![0] as ProjectFeedCard })}
      />,
    );
    expect(screen.queryByTestId('mobile-tab-pager')).toBeNull();
    expect(screen.getByTestId('feed-discussion').textContent).toContain(
      'Срочный вопрос по фундаменту',
    );

    // Все остальные подвкладки проекта монтируются лениво при переходе на них.
    const chConv = { id: 'conv-ch' } as ConversationListItem;
    const genConv = { id: 'conv-gen' } as ConversationListItem;
    for (const [activeTab, testId] of [
      ['channel', 'channel-view'],
      ['general', 'conv-pane'],
      ['folders', 'folders-tab'],
      ['tasks', 'entity-tab-task'],
      ['letters', 'entity-tab-letter'],
    ] as const) {
      rerender(
        <MobileProjectSpaceBody
          {...makeProps({ activeTab, channelConv: chConv, generalConv: genConv })}
        />,
      );
      expect(screen.getByTestId(testId)).toBeTruthy();
    }

    // Пустые состояния канала и общего чата.
    rerender(
      <MobileProjectSpaceBody
        {...makeProps({ activeTab: 'channel', channelConv: null, generalConv: null })}
      />,
    );
    expect(screen.queryByTestId('channel-view')).toBeNull();
    rerender(
      <MobileProjectSpaceBody
        {...makeProps({ activeTab: 'general', channelConv: null, generalConv: null })}
      />,
    );
    expect(screen.queryByTestId('conv-pane')).toBeNull();
  });

  it('useProjectSpaceMobileHistory пошагово закрывает многоуровневые слои (обсуждение + «О проекте») по «Назад» и откатывает программно', () => {
    const fakeHistory = createFakeHistory();
    const detach = attachMobileHistory(fakeHistory);
    const onBackCloseLayer = vi.fn();

    const { rerender, unmount } = renderHook(
      ({ layerDepth }) =>
        useProjectSpaceMobileHistory({ enabled: true, layerDepth, onBackCloseLayer }),
      { initialProps: { layerDepth: 0 } },
    );
    expect(fakeHistory.depth).toBe(1);

    // Слой 1: обсуждение в Ленте; слой 2: поверх него «О проекте».
    rerender({ layerDepth: 1 });
    rerender({ layerDepth: 2 });
    expect(fakeHistory.depth).toBe(3);
    expect(fakeHistory.location.state.nodusProjectDrillDepth).toBe(2);

    // Первое «Назад» закрывает только «О проекте», обсуждение остаётся со своей записью в истории.
    act(() => fakeHistory.back());
    expect(onBackCloseLayer).toHaveBeenLastCalledWith(1);
    expect(fakeHistory.depth).toBe(2);
    expect(fakeHistory.location.state.nodusProjectDrillDepth).toBe(1);

    // Второе «Назад» закрывает обсуждение и возвращает в «Ленту» проекта.
    act(() => fakeHistory.back());
    expect(onBackCloseLayer).toHaveBeenLastCalledWith(1);
    expect(fakeHistory.depth).toBe(1);

    // Многошаговый откат (go(-2)) передаёт steps = 2 в одном вызове onBackCloseLayer.
    rerender({ layerDepth: 0 });
    rerender({ layerDepth: 2 });
    expect(fakeHistory.depth).toBe(3);
    act(() => fakeHistory.go(-2));
    expect(onBackCloseLayer).toHaveBeenLastCalledWith(2);
    expect(fakeHistory.depth).toBe(1);

    // Программное закрытие кнопкой ← откатывает запись через history.back().
    rerender({ layerDepth: 0 });
    rerender({ layerDepth: 1 });
    expect(fakeHistory.depth).toBe(2);
    rerender({ layerDepth: 0 });
    expect(fakeHistory.depth).toBe(1);

    unmount();
    detach();
  });
});
