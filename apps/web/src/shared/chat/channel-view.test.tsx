// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useJumpStore } from './jump-store.js';

/** Смонтированные экземпляры окна треда: вариант и застал ли экземпляр цель
 *  прыжка ЭТОГО треда на маунте. Загушка ведёт себя как jump-резидент окна
 *  (use-jump-responder.ts): совпавшая цель исполняется и забирается одноразово. */
const h = vi.hoisted(() => ({
  mounts: [] as Array<{ variant: string; sawTarget: boolean }>,
}));

vi.mock('./thread-feed.js', () => ({ ThreadFeed: () => null }));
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
    return null;
  },
}));

import { ChannelView } from './channel-view.js';
import { MIN_SIDE_BY_SIDE } from './channel-layout.js';

/**
 * Канал: окно треда и замер контейнера (#42, #1135). Раскладку (side или
 * drill-down) выбирает ширина контейнера, которую хук меряет в layout-эффекте
 * ПОСЛЕ первого рендера: первый коммит всегда идёт с «узким» контейнером.
 */

const CONV = '11111111-1111-4111-8111-111111111111';
const ROOT = '22222222-2222-4222-8222-222222222222';

// jsdom без раскладки: каналу нужен ResizeObserver (замер контейнера).
class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
vi.stubGlobal('ResizeObserver', ResizeObserverStub);

function stubContainerWidth(width: number): void {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get() {
      return width;
    },
  });
}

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
});

afterEach(() => {
  cleanup();
  useJumpStore.setState({ target: null });
});

describe('ChannelView: окно треда монтируется по замеренной раскладке', () => {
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
});
