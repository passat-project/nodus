// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@nodus/contracts';

import { resetAttentionForTests } from '../attention/attention-store.js';
import { useScrollEndStore } from './scroll-end-store.js';
import { isAtBottom, pinnedScrollTop, useIncomingFollow } from './use-incoming-follow.js';

/** Догон входящих (#132): «у низа» — просит скролл в конец, в истории — нет;
 *  свои сообщения догон просит сам композер (хук их пропускает). */

const msg = (id: string, authorId: string): ChatMessage => ({
  id,
  conversationId: 'c1',
  seq: 1,
  clientMessageId: 'client-1',
  author: { id: authorId, displayName: authorId, avatarUrl: null },
  text: 'текст',
  replyToId: null,
  reply: null,
  threadRootId: null,
  threadRepliesCount: 0,
  reactions: [],
  attachments: [],
  editedAt: null,
  deletedAt: null,
  pinned: false,
  forwardedFrom: null,
  readAt: null,
  readBy: [],
  urgent: false,
  mentionedUserIds: [],
  linkPreview: null,
  createdAt: '2026-09-28T09:00:00Z',
});

function makeViewport(scrollHeight: number, clientHeight: number): HTMLElement {
  const el = document.createElement('div');
  Object.defineProperty(el, 'scrollHeight', { value: scrollHeight, configurable: true });
  Object.defineProperty(el, 'clientHeight', { value: clientHeight, configurable: true });
  Object.defineProperty(el, 'scrollTop', { value: 0, writable: true, configurable: true });
  return el;
}

function Probe({
  items,
  enabled,
  viewport,
  meId,
  backgroundFollow,
  unreadAnchorId,
  onAfterBackgroundScroll,
  onRevealUnreadAnchor,
}: {
  items: ChatMessage[];
  enabled: boolean;
  viewport: HTMLElement;
  meId?: string;
  backgroundFollow?: boolean;
  unreadAnchorId?: string | null;
  onAfterBackgroundScroll?: () => void;
  onRevealUnreadAnchor?: (messageId: string, onReady: (row: HTMLElement | null) => void) => void;
}) {
  useIncomingFollow({
    scope: 'conversation:c1',
    items,
    meId,
    viewportRef: { current: viewport },
    enabled,
    backgroundFollow,
    unreadAnchorId,
    onAfterBackgroundScroll,
    onRevealUnreadAnchor,
  });
  return null;
}

beforeEach(() => {
  // JSdom не в фокусе: для догона модель внимания должна быть «окно на виду».
  resetAttentionForTests();
});

afterEach(() => {
  cleanup();
  useScrollEndStore.setState({ requests: {} });
});

describe('isAtBottom', () => {
  it('порог 32px от низа', () => {
    const vp = makeViewport(1000, 500);
    vp.scrollTop = 469; // остаток 31px — у низа
    expect(isAtBottom(vp)).toBe(true);
    vp.scrollTop = 460; // остаток 40px — в истории
    expect(isAtBottom(vp)).toBe(false);
  });
});

describe('pinnedScrollTop (#847: рост и сброс поля ввода)', () => {
  const base = { scrollHeight: 2603, scrollTop: 1964, prevClientHeight: 639, clientHeight: 639 };
  it('поле выросло (вьюпорт сжался) — точный низ под новую высоту', () => {
    expect(
      pinnedScrollTop({ ...base, scrollTop: 1835, prevClientHeight: 768, clientHeight: 639 }),
    ).toBe(1964); // 2603 - 639
  });

  it('поле уменьшилось (вьюпорт вырос) — точный низ, а не «минус дельта»', () => {
    expect(
      pinnedScrollTop({ ...base, scrollTop: 1964, prevClientHeight: 639, clientHeight: 768 }),
    ).toBe(1835); // 2603 - 768
  });

  it('не у низа — рост поля ленту не двигает (читаем историю)', () => {
    expect(
      pinnedScrollTop({ ...base, scrollTop: 900, prevClientHeight: 768, clientHeight: 639 }),
    ).toBeNull();
  });

  it('scroll-событие от самого ресайза уже пометило «не у низа» — пин по геометрии ДО', () => {
    // scrollTop 1964 при прежней высоте 639 — ровно низ; после сжатия
    // вьюпорта (аттрибут «не у низа») пин всё равно обязан сработать.
    expect(
      pinnedScrollTop({ ...base, scrollTop: 1835, prevClientHeight: 768, clientHeight: 639 }),
    ).not.toBeNull();
  });

  it('высота не изменилась — сдвига нет', () => {
    expect(pinnedScrollTop({ ...base, prevClientHeight: 700, clientHeight: 700 })).toBeNull();
  });

  it('дробные высоты (масштаб ОС 125%): накопленной щели не остаётся', () => {
    // Удаление текста по одной клавише = серия дробных ресайзов; при
    // инкрементальном сдвиге щель копилась в пиксели и появлялась стрелка.
    let clientHeight = 768.4;
    let scrollTop = 2603.2 - clientHeight;
    for (let i = 1; i <= 12; i += 1) {
      const next = i % 2 === 0 ? 768.4 : 639.7;
      const top = pinnedScrollTop({
        prevClientHeight: clientHeight,
        clientHeight: next,
        scrollHeight: 2603.2,
        scrollTop,
      });
      expect(top).not.toBeNull();
      scrollTop = top!;
      clientHeight = next;
    }
    expect(2603.2 - scrollTop - clientHeight).toBeCloseTo(0, 9);
  });
});

describe('useIncomingFollow', () => {
  it('чужое сообщение при «у низа» — запрос догона auto', async () => {
    const viewport = makeViewport(1000, 500);
    viewport.scrollTop = 480; // у низа
    const spy = vi.fn();
    const unsub = useScrollEndStore.subscribe((s) => {
      const r = s.requests['conversation:c1'];
      if (r) spy(r.behavior);
    });
    const { rerender } = render(<Probe items={[msg('m1', 'them')]} enabled viewport={viewport} />);
    // Прибыло чужое.
    act(() => {
      rerender(
        <Probe items={[msg('m1', 'them'), msg('m2', 'them')]} enabled viewport={viewport} />,
      );
    });
    expect(spy).toHaveBeenCalledWith('auto');
    unsub();
  });

  it('в истории (выше низа) — догона нет; своё сообщение — тоже нет', async () => {
    const viewport = makeViewport(1000, 500);
    viewport.scrollTop = 100; // далеко от низа
    const spy = vi.fn();
    const unsub = useScrollEndStore.subscribe((s) => {
      if (s.requests['conversation:c1']) spy();
    });
    const { rerender } = render(
      <Probe items={[msg('m1', 'them')]} enabled viewport={viewport} meId="me" />,
    );
    act(() => {
      rerender(
        <Probe
          items={[msg('m1', 'them'), msg('m2', 'them'), msg('m3', 'me')]}
          enabled
          viewport={viewport}
          meId="me"
        />,
      );
    });
    expect(spy).not.toHaveBeenCalled();
    unsub();
  });

  it('в фоне (свёрнуто/второй монитор): scroll-end-store не дёргается, лента подкручивается к новым в пределах экрана от плашки (#1569)', async () => {
    resetAttentionForTests({ focused: false });
    const viewport = document.createElement('div');
    let scrollHeight = 1000;
    let scrollTop = 500; // у низа: 1000 - 500 - 500 = 0
    Object.defineProperty(viewport, 'scrollHeight', {
      get: () => scrollHeight,
      configurable: true,
    });
    Object.defineProperty(viewport, 'clientHeight', { value: 500, configurable: true });
    Object.defineProperty(viewport, 'scrollTop', {
      get: () => scrollTop,
      set: (v: number) => {
        scrollTop = v;
      },
      configurable: true,
    });
    viewport.getBoundingClientRect = () =>
      ({ top: 0, bottom: 500, height: 500, left: 0, right: 400, width: 400 }) as DOMRect;

    const divider = document.createElement('div');
    divider.setAttribute('data-divider-for', 'm2');
    // Плашка стоит в контенте на y=1000 (rect.top = 1000 - scrollTop).
    divider.getBoundingClientRect = () =>
      ({
        top: 1000 - scrollTop,
        bottom: 1024 - scrollTop,
        height: 24,
        left: 0,
        right: 400,
        width: 400,
      }) as DOMRect;
    viewport.appendChild(divider);

    const spy = vi.fn();
    const unsub = useScrollEndStore.subscribe((s) => {
      if (s.requests['conversation:c1']) spy();
    });
    const afterScroll = vi.fn();
    const { rerender } = render(
      <Probe
        items={[msg('m1', 'them')]}
        enabled
        viewport={viewport}
        backgroundFollow
        onAfterBackgroundScroll={afterScroll}
      />,
    );

    // Пришло 2 коротких сообщения (+120 px) — всё помещается на экран, лента в самом низу.
    scrollHeight = 1120;
    act(() => {
      rerender(
        <Probe
          items={[msg('m1', 'them'), msg('m2', 'them')]}
          enabled
          viewport={viewport}
          backgroundFollow
          onAfterBackgroundScroll={afterScroll}
        />,
      );
    });
    expect(spy).not.toHaveBeenCalled();
    expect(scrollTop).toBe(620); // 1120 - 500
    // onAfterBackgroundScroll отложен в microtask вне useLayoutEffect (без flushSync-ошибки React 19).
    expect(afterScroll).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(afterScroll).toHaveBeenCalledTimes(1);

    // Пришло ещё 100 сообщений (+5000 px) — лента останавливается на плашке с контекстом сверху (96 px).
    scrollHeight = 6120;
    act(() => {
      rerender(
        <Probe
          items={[msg('m1', 'them'), msg('m2', 'them'), msg('m3', 'them')]}
          enabled
          viewport={viewport}
          backgroundFollow
          onAfterBackgroundScroll={afterScroll}
        />,
      );
    });
    expect(scrollTop).toBe(1000 - 96); // 904: плашка на 96 px ниже верхнего края
    unsub();
  });

  it('enabled=false (якорь открытия) — догона нет', async () => {
    const viewport = makeViewport(1000, 500);
    viewport.scrollTop = 480;
    const spy = vi.fn();
    const unsub = useScrollEndStore.subscribe((s) => {
      if (s.requests['conversation:c1']) spy();
    });
    const { rerender } = render(
      <Probe items={[msg('m1', 'them')]} enabled={false} viewport={viewport} />,
    );
    act(() => {
      rerender(
        <Probe
          items={[msg('m1', 'them'), msg('m2', 'them')]}
          enabled={false}
          viewport={viewport}
        />,
      );
    });
    expect(spy).not.toHaveBeenCalled();
    unsub();
  });

  it('pre-paint компенсация (р.5): рост scrollHeight у низа докручивает scrollTop синхронно', () => {
    // Баг «первая после F5 реакция дёргает ленту»: чип реакции растит
    // высоту последнего сообщения — пока пользователь у низа, scrollTop
    // дорисовывается ДО отрисовки кадра, рывка нет.
    const viewport = document.createElement('div');
    let scrollHeight = 1000;
    let scrollTop = 480; // 1000-480-500=20 ≤ 32 → у низа
    Object.defineProperty(viewport, 'scrollHeight', {
      get: () => scrollHeight,
      configurable: true,
    });
    Object.defineProperty(viewport, 'clientHeight', { value: 500, configurable: true });
    Object.defineProperty(viewport, 'scrollTop', {
      get: () => scrollTop,
      set: (v: number) => {
        scrollTop = v;
      },
      configurable: true,
    });
    const { rerender } = render(<Probe items={[]} enabled viewport={viewport} />);
    // Высота выросла на 120 (появился чип реакции) до кадра отрисовки.
    scrollHeight = 1120;
    act(() => {
      rerender(<Probe items={[]} enabled viewport={viewport} />);
    });
    expect(scrollTop).toBe(600); // 480 + 120 — докручено синхронно с рендером
  });

  it('pre-paint компенсация: в истории и при enabled=false (якорь) — не крутит', () => {
    const viewport = document.createElement('div');
    let scrollHeight = 1000;
    let scrollTop = 100; // далеко от низа
    Object.defineProperty(viewport, 'scrollHeight', {
      get: () => scrollHeight,
      configurable: true,
    });
    Object.defineProperty(viewport, 'clientHeight', { value: 500, configurable: true });
    Object.defineProperty(viewport, 'scrollTop', {
      get: () => scrollTop,
      set: (v: number) => {
        scrollTop = v;
      },
      configurable: true,
    });
    const { rerender } = render(<Probe items={[]} enabled viewport={viewport} />);
    scrollHeight = 1500;
    act(() => {
      rerender(<Probe items={[]} enabled viewport={viewport} />);
    });
    expect(scrollTop).toBe(100); // читает историю — низ «отклеился», не тянем

    // Фаза якоря (enabled=false): рост не компенсируем, высоту лишь помним.
    scrollHeight = 2000;
    act(() => {
      rerender(<Probe items={[]} enabled={false} viewport={viewport} />);
    });
    expect(scrollTop).toBe(100);
  });
});
