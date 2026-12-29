// @vitest-environment jsdom
import { Activity, useRef } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import type { ChatMessage } from '@nodus/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TabContextProvider } from '../lib/tab-context.js';
import { useFeedPositionMemory } from './feed-position.js';
import { useFeedPositionStore } from './feed-position-store.js';
import { measureBlocks } from './feed-window-geometry.js';

function makeMessage(id: string, seq: number): ChatMessage {
  return {
    id,
    conversationId: 'c1',
    authorId: 'u2',
    author: { id: 'u2', displayName: 'Коллега', avatarUrl: null },
    text: `Сообщение ${seq}`,
    textFormat: 'plain',
    kind: 'message',
    seq,
    createdAt: '2026-12-29T00:00:00.000Z',
    editedAt: null,
    deletedAt: null,
    replyToId: null,
    reply: null,
    threadRootId: null,
    threadRepliesCount: 0,
    threadLastReplyAt: null,
    attachments: [],
    reactions: [],
    readAt: null,
    readBy: [],
    mentions: [],
    poll: null,
    forwardedFrom: null,
    pinned: false,
    clientMessageId: `cm-${seq}`,
  } as unknown as ChatMessage;
}

const ITEMS = [makeMessage('m1', 1), makeMessage('m2', 2), makeMessage('m3', 3)];

function FeedTabProbe({
  tabId,
  active,
  initialScrollTop,
  onViewport,
}: {
  tabId: string;
  active: boolean;
  initialScrollTop: number;
  onViewport: (el: HTMLDivElement | null) => void;
}) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  useFeedPositionMemory({
    userId: 'u1',
    scope: 'conv:c1',
    viewportRef,
    items: ITEMS,
    enabled: true,
  });

  return (
    <div
      ref={(node) => {
        if (node && !viewportRef.current) {
          Object.defineProperty(node, 'clientHeight', {
            configurable: true,
            get: () => (node.style.display === 'none' ? 0 : 400),
          });
          Object.defineProperty(node, 'scrollHeight', {
            configurable: true,
            get: () => 2000,
          });
          node.scrollTop = initialScrollTop;
        }
        viewportRef.current = node;
        onViewport(node);
      }}
      data-testid={`vp-${tabId}`}
      data-active={String(active)}
    >
      {ITEMS.map((m) => (
        <div key={m.id} data-message-id={m.id}>
          {m.text}
        </div>
      ))}
    </div>
  );
}

beforeEach(() => {
  useFeedPositionStore.setState({ byUser: {} });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Р7 (#1992): независимый скролл чата в React <Activity> и measureBlocks', () => {
  it('две вкладки одного чата сохраняют независимые scrollTop при переключениях T1 ↔ T2', () => {
    let vp1: HTMLDivElement | null = null;
    let vp2: HTMLDivElement | null = null;

    const renderPair = (activeTab: 't1' | 't2') => (
      <>
        <Activity mode={activeTab === 't1' ? 'visible' : 'hidden'}>
          <TabContextProvider tabId="t1" isActive={activeTab === 't1'}>
            <FeedTabProbe
              tabId="t1"
              active={activeTab === 't1'}
              initialScrollTop={1600}
              onViewport={(el) => {
                if (el) vp1 = el;
              }}
            />
          </TabContextProvider>
        </Activity>
        <Activity mode={activeTab === 't2' ? 'visible' : 'hidden'}>
          <TabContextProvider tabId="t2" isActive={activeTab === 't2'}>
            <FeedTabProbe
              tabId="t2"
              active={activeTab === 't2'}
              initialScrollTop={320}
              onViewport={(el) => {
                if (el) vp2 = el;
              }}
            />
          </TabContextProvider>
        </Activity>
      </>
    );

    const { rerender } = render(renderPair('t1'));
    expect(vp1).not.toBeNull();
    expect(vp1!.scrollTop).toBe(1600);

    // Переключаемся на T2 (прокручено вверх на 320px), имитируя сброс scrollTop браузером на display:none.
    act(() => {
      rerender(renderPair('t2'));
    });
    expect(vp2).not.toBeNull();
    expect(vp2!.scrollTop).toBe(320);

    // Сдвигаем T2 ещё выше до 140px и возвращаемся на T1.
    vp2!.scrollTop = 140;
    vp1!.scrollTop = 0; // имитация сброса scrollTop браузером, пока T1 была скрыта
    act(() => {
      rerender(renderPair('t1'));
    });
    // T1 восстановилась внизу (1600), а не прыгнула на 0 или на 140!
    expect(vp1!.scrollTop).toBe(1600);

    // Возвращаемся на T2 (предварительно обнулив scrollTop как при display:none).
    vp2!.scrollTop = 0;
    act(() => {
      rerender(renderPair('t2'));
    });
    // T2 восстановила ровно свою позицию 140px!
    expect(vp2!.scrollTop).toBe(140);
  });

  it('measureBlocks не затирает память высот нулями при display: none скрытой вкладки', () => {
    const el1 = document.createElement('div');
    el1.getBoundingClientRect = () => ({ width: 400, height: 80 }) as DOMRect;
    const el2 = document.createElement('div');
    el2.getBoundingClientRect = () => ({ width: 400, height: 100 }) as DOMRect;
    const blockEls = new Map<string, HTMLElement>([
      ['b1', el1],
      ['b2', el2],
    ]);

    const visibleRes = measureBlocks(
      'conv:zero-test',
      { keys: ['b1', 'b2'], range: { start: 0, end: 2 } },
      blockEls,
      60,
      0,
    );
    expect(visibleRes.estimate).toBe(90);

    // Скрываем вкладку (`display: none` — у всех блоков высота 0): прежние измерения и оценка сохраняются.
    el1.getBoundingClientRect = () => ({ width: 0, height: 0 }) as DOMRect;
    el2.getBoundingClientRect = () => ({ width: 0, height: 0 }) as DOMRect;
    const hiddenRes = measureBlocks(
      'conv:zero-test',
      { keys: ['b1', 'b2'], range: { start: 0, end: 2 } },
      blockEls,
      visibleRes.estimate,
      0,
    );
    expect(hiddenRes.estimate).toBe(90);
    expect(hiddenRes.offsets[1]).toBe(80);
  });
});
