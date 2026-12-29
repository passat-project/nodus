// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui, type ChatMessage } from '@nodus/contracts';

import { useChatDrafts } from './chat-drafts.js';
import { useJumpStore } from './jump-store.js';

/** Смонтированные экземпляры окна треда: вариант и застал ли экземпляр цель
 *  прыжка ЭТОГО треда на маунте. Заглушка ведёт себя как jump-резидент окна
 *  (use-jump-responder.ts): совпавшая цель исполняется и забирается одноразово. */
const h = vi.hoisted(() => ({
  mounts: [] as Array<{ variant: string; sawTarget: boolean }>,
}));

vi.mock('./thread-feed.js', () => ({ ThreadFeed: () => <div data-testid="thread-feed" /> }));
vi.mock('./thread-pane.js', () => ({
  ThreadPane: (props: {
    variant: 'drill' | 'side';
    threadRootId: string;
    conversationId: string;
  }) => {
    useEffect(() => {
      const target = useJumpStore.getState().target;
      const mine =
        target?.conversationId === props.conversationId &&
        target?.threadRootId === props.threadRootId;
      h.mounts.push({ variant: props.variant, sawTarget: mine });
      if (target && mine) useJumpStore.getState().consume(target.nonce);
    }, [props.conversationId, props.threadRootId, props.variant]);
    return <div data-testid={`thread-pane-${props.variant}`} />;
  },
}));

import { ChannelView } from './channel-view.js';
import { MIN_SIDE_BY_SIDE } from './channel-layout.js';

/**
 * Канал: окно треда, замер контейнера (#42, #1135, #1367) и перегородка
 * ресайза (#1366). Раскладку (side или drill-down) выбирает ширина контейнера,
 * которую хук меряет в layout-эффекте ПОСЛЕ первого рендера: первый коммит
 * всегда идёт с «узким» контейнером.
 */

const CONV = '11111111-1111-4111-8111-111111111111';
const ROOT = '22222222-2222-4222-8222-222222222222';
const ROOT2 = '33333333-3333-4333-8333-333333333333';

/** jsdom без раскладки: каналу нужен ResizeObserver (замер контейнера). */
class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

/** Подменить ширину контейнера канала в jsdom для проверки выбора раскладки. */
function stubContainerWidth(width: number): void {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(width);
}

/** Отрендерить канал с заданным активным тредом (или без треда). */
function renderView(threadRootId: string | null) {
  return render(
    <ChannelView
      conversationId={CONV}
      threadRootId={threadRootId}
      onOpenThread={vi.fn()}
      onCloseThread={vi.fn()}
    />,
  );
}

beforeEach(() => {
  h.mounts.length = 0;
  useJumpStore.setState({ target: null });
  useChatDrafts.setState({ drafts: {} });
  vi.stubGlobal('ResizeObserver', ResizeObserverStub);
});

afterEach(() => {
  cleanup();
  useJumpStore.setState({ target: null });
  useChatDrafts.setState({ drafts: {} });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('ChannelView: окно треда монтируется по замеренной раскладке (#1367)', () => {
  it('широкий контейнер, тред открыт на маунте — один экземпляр и сразу side', () => {
    stubContainerWidth(MIN_SIDE_BY_SIDE + 400);
    renderView(ROOT);
    expect(h.mounts.map((m) => m.variant)).toEqual(['side']);
  });

  it('цель прыжка достаётся настоящему окну, а не короткоживущему drill', () => {
    stubContainerWidth(MIN_SIDE_BY_SIDE + 400);
    useJumpStore.getState().request(CONV, 'edited-reply', ROOT);
    renderView(ROOT);
    // Цель достаётся настоящему (единственному) окну и исполняется им.
    // До правки первый коммит монтировал drill: его резидент забирал цель,
    // и side открывался уже без цели — в конец обсуждения вместо
    // отредактированного сообщения.
    expect(JSON.stringify(h.mounts)).toBe(JSON.stringify([{ variant: 'side', sawTarget: true }]));
    expect(useJumpStore.getState().target).toBeNull();
  });

  it('узкий контейнер — drill-down, без промежуточных side', () => {
    stubContainerWidth(MIN_SIDE_BY_SIDE - 300);
    renderView(ROOT);
    expect(h.mounts.map((m) => m.variant)).toEqual(['drill']);
  });

  it('тред открыт позже, контейнер уже замерен — side без лишних экземпляров', () => {
    stubContainerWidth(MIN_SIDE_BY_SIDE + 400);
    const view = renderView(null);
    expect(h.mounts).toEqual([]);
    view.rerender(
      <ChannelView
        conversationId={CONV}
        threadRootId={ROOT}
        onOpenThread={vi.fn()}
        onCloseThread={vi.fn()}
      />,
    );
    expect(h.mounts.map((m) => m.variant)).toEqual(['side']);
  });

  it('открытие треда после смены ширины контейнера замеряет ширину до кадра — без stale drill', () => {
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get');
    width.mockReturnValue(MIN_SIDE_BY_SIDE - 300);
    const view = renderView(ROOT);
    expect(h.mounts.map((m) => m.variant)).toEqual(['drill']);

    view.rerender(
      <ChannelView
        conversationId={CONV}
        threadRootId={null}
        onOpenThread={vi.fn()}
        onCloseThread={vi.fn()}
      />,
    );
    width.mockReturnValue(MIN_SIDE_BY_SIDE + 400);
    view.rerender(
      <ChannelView
        conversationId={CONV}
        threadRootId={ROOT}
        onOpenThread={vi.fn()}
        onCloseThread={vi.fn()}
      />,
    );
    expect(h.mounts.map((m) => m.variant)).toEqual(['drill', 'side']);
  });

  it('переключение окна треда сохраняет transition ширины', () => {
    stubContainerWidth(MIN_SIDE_BY_SIDE + 400);
    const view = renderView(null);
    view.rerender(
      <ChannelView
        conversationId={CONV}
        threadRootId={ROOT}
        onOpenThread={vi.fn()}
        onCloseThread={vi.fn()}
      />,
    );
    const pane = screen.getByTestId('thread-pane-side');
    const column = pane.parentElement?.parentElement;
    expect(column?.className).toContain('transition-[width]');
  });

  it('открытие и смена треда не перемонтируют ленту и обёртку окна', () => {
    stubContainerWidth(MIN_SIDE_BY_SIDE + 400);
    const view = renderView(null);
    const feed = screen.getByTestId('thread-feed');
    const props = {
      conversationId: CONV,
      onOpenThread: vi.fn(),
      onCloseThread: vi.fn(),
    };
    view.rerender(<ChannelView {...props} threadRootId={ROOT} />);
    expect(screen.getByTestId('thread-feed')).toBe(feed);
    expect(screen.getAllByTestId('thread-pane-side')).toHaveLength(1);

    view.rerender(<ChannelView {...props} threadRootId={ROOT2} />);
    expect(screen.getByTestId('thread-feed')).toBe(feed);
    expect(screen.getAllByTestId('thread-pane-side')).toHaveLength(1);
  });
});

describe('ChannelView: перегородка окна треда (#1366)', () => {
  it('хит-зона начинается на границе и не нависает над лентой', () => {
    stubContainerWidth(MIN_SIDE_BY_SIDE + 560);
    renderView(ROOT);

    const handle = screen.getByRole('separator', { name: ui.common.resizePanel });
    // Правый край ленты — её скроллбар: ручка живёт справа от линии, в окне
    // треда, а не в отрицательном отступе поверх ленты.
    expect(handle.className).toContain('left-0');
    expect(handle.className).not.toContain('-left');
    expect(handle.className).not.toContain('translate-x');
  });

  it('при закрытом треде перегородка имеет ширину w-0 (без сдвига правой границы канала на 1px)', () => {
    stubContainerWidth(MIN_SIDE_BY_SIDE + 560);
    const { container } = renderView(null);
    const divider = container.querySelector('.opacity-0');
    expect(divider?.className).toContain('w-0');
    expect(divider?.className).not.toContain('w-px');
  });
});

describe('ChannelView: каскад Escape в окне треда (#2007)', () => {
  it('первый Escape сбрасывает цитату ответа в треде, второй закрывает панель треда', () => {
    stubContainerWidth(MIN_SIDE_BY_SIDE + 400);
    const onCloseThread = vi.fn();
    render(
      <ChannelView
        conversationId={CONV}
        threadRootId={ROOT}
        onOpenThread={vi.fn()}
        onCloseThread={onCloseThread}
      />,
    );

    const threadScope = `thread:${ROOT}`;
    useChatDrafts.getState().setReply(threadScope, {
      id: 'reply-1',
      conversationId: CONV,
      threadRootId: ROOT,
      clientMessageId: 'client-reply-1',
      seq: 2,
      kind: 'user',
      text: 'Исходное сообщение',
      textFormat: 'markdown',
      author: { id: 'u-1', displayName: 'Иван Петров', avatarUrl: null },
      replyToId: null,
      reply: null,
      forwardedFrom: null,
      attachments: [],
      reactions: [],
      urgent: false,
      pinnedAt: null,
      editedAt: null,
      deletedAt: null,
      createdAt: '2026-12-29T10:00:00.000Z',
    } as unknown as ChatMessage);

    // 1-й Escape сбрасывает цитату ответа, панель треда остаётся открытой.
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(useChatDrafts.getState().drafts[threadScope]?.reply).toBeUndefined();
    expect(onCloseThread).not.toHaveBeenCalled();

    // 2-й Escape закрывает саму панель треда.
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onCloseThread).toHaveBeenCalledTimes(1);
  });
});
