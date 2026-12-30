// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UnreadReactionAnchor } from '@nodus/contracts';

import { isUserActive } from '../attention/attention-store.js';
import { useReactionReadTracker } from './use-reaction-read-tracker.js';

let attentionListeners = new Set<() => void>();

vi.mock('../attention/attention-store.js', () => ({
  isUserActive: vi.fn(() => true),
  subscribeAttention: (cb: () => void) => {
    attentionListeners.add(cb);
    return () => attentionListeners.delete(cb);
  },
}));

vi.mock('../attention/modal-layers.js', () => ({
  useModalLayerCovered: () => false,
}));

vi.mock('../lib/surface-visibility.js', () => ({
  useSurfaceVisible: () => true,
}));

const MSG_VISIBLE = '11111111-1111-4111-8111-111111111111';
const MSG_OFFSCREEN = '22222222-2222-4222-8222-222222222222';

function makeRect(top: number, bottom: number, width = 300): DOMRect {
  return {
    top,
    bottom,
    left: 0,
    right: width,
    width,
    height: bottom - top,
    x: 0,
    y: top,
    toJSON: () => ({}),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  attentionListeners = new Set();
  vi.mocked(isUserActive).mockReturnValue(true);
  if (typeof globalThis.CSS === 'undefined') {
    (globalThis as unknown as { CSS: { escape: (s: string) => string } }).CSS = {
      escape: (s: string) => s,
    };
  }
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
    return window.setTimeout(() => cb(0), 0);
  });
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
    window.clearTimeout(id);
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('useReactionReadTracker (#1845)', () => {
  it('вызывает onSeen после 350 мс выдержки только для видимого в viewport сообщения', () => {
    const viewport = document.createElement('div');
    viewport.getBoundingClientRect = () => makeRect(0, 500);
    const visibleRow = document.createElement('div');
    visibleRow.setAttribute('data-message-id', MSG_VISIBLE);
    visibleRow.getBoundingClientRect = () => makeRect(100, 180);
    const hiddenRow = document.createElement('div');
    hiddenRow.setAttribute('data-message-id', MSG_OFFSCREEN);
    hiddenRow.getBoundingClientRect = () => makeRect(700, 780);
    viewport.appendChild(visibleRow);
    viewport.appendChild(hiddenRow);

    const viewportRef = createRef<HTMLElement | null>();
    viewportRef.current = viewport;
    const onSeen = vi.fn();
    const anchors: UnreadReactionAnchor[] = [
      { messageId: MSG_VISIBLE, seq: 10, threadRootId: null, count: 2 },
      { messageId: MSG_OFFSCREEN, seq: 12, threadRootId: null, count: 1 },
    ];

    const { rerender, unmount } = renderHook(
      ({ list, active }: { list: UnreadReactionAnchor[]; active: boolean }) =>
        useReactionReadTracker({
          viewportRef,
          anchors: list,
          threadRootId: null,
          enabled: active,
          onSeen,
        }),
      { initialProps: { list: anchors, active: true } },
    );

    vi.advanceTimersByTime(340);
    expect(onSeen).not.toHaveBeenCalled();

    vi.advanceTimersByTime(20);
    expect(onSeen).toHaveBeenCalledTimes(1);
    expect(onSeen).toHaveBeenCalledWith([MSG_VISIBLE]);

    // Повторный скролл не шлёт повторно уже отправленный messageId.
    viewport.dispatchEvent(new Event('scroll'));
    vi.advanceTimersByTime(400);
    expect(onSeen).toHaveBeenCalledTimes(1);

    // При обновлении списка якорей старый id снимается из защиты.
    rerender({ list: [anchors[1]!], active: true });
    unmount();
  });

  it('не гасит реакции при неактивном внимании пользователя', () => {
    vi.mocked(isUserActive).mockReturnValue(false);
    const viewport = document.createElement('div');
    viewport.getBoundingClientRect = () => makeRect(0, 500);
    const row = document.createElement('div');
    row.setAttribute('data-message-id', MSG_VISIBLE);
    row.getBoundingClientRect = () => makeRect(100, 180);
    viewport.appendChild(row);

    const viewportRef = createRef<HTMLElement | null>();
    viewportRef.current = viewport;
    const onSeen = vi.fn();

    renderHook(() =>
      useReactionReadTracker({
        viewportRef,
        anchors: [{ messageId: MSG_VISIBLE, seq: 10, threadRootId: null, count: 1 }],
        threadRootId: null,
        enabled: true,
        onSeen,
      }),
    );

    vi.advanceTimersByTime(500);
    expect(onSeen).not.toHaveBeenCalled();

    // Возврат внимания запускает проверку и после 350 мс гасит реакцию.
    vi.mocked(isUserActive).mockReturnValue(true);
    for (const listener of attentionListeners) listener();
    vi.advanceTimersByTime(360);
    expect(onSeen).toHaveBeenCalledWith([MSG_VISIBLE]);
  });

  it('при ошибке onSeen держит 5с cooldown и не уходит в бесконечный цикл повторов', async () => {
    const viewport = document.createElement('div');
    viewport.getBoundingClientRect = () => makeRect(0, 500);
    const row = document.createElement('div');
    row.setAttribute('data-message-id', MSG_VISIBLE);
    row.getBoundingClientRect = () => makeRect(100, 180);
    viewport.appendChild(row);

    const viewportRef = createRef<HTMLElement | null>();
    viewportRef.current = viewport;
    const onSeen = vi.fn().mockRejectedValueOnce(new Error('500')).mockResolvedValueOnce(undefined);

    renderHook(() =>
      useReactionReadTracker({
        viewportRef,
        anchors: [{ messageId: MSG_VISIBLE, seq: 10, threadRootId: null, count: 1 }],
        threadRootId: null,
        enabled: true,
        onSeen,
      }),
    );

    vi.advanceTimersByTime(360);
    await Promise.resolve();
    await Promise.resolve();
    expect(onSeen).toHaveBeenCalledTimes(1);

    // В течение 5с cooldown повторный скролл не вызывает новую попытку.
    viewport.dispatchEvent(new Event('scroll'));
    vi.advanceTimersByTime(2000);
    expect(onSeen).toHaveBeenCalledTimes(1);

    // После истечения 5с cooldown повторная прокрутка снова отправляет запрос.
    vi.advanceTimersByTime(3500);
    viewport.dispatchEvent(new Event('scroll'));
    vi.advanceTimersByTime(360);
    expect(onSeen).toHaveBeenCalledTimes(2);
  });

  it('после оптимистичного удаления из anchors во время полёта повторная реакция на то же сообщение гасится (#1845)', async () => {
    const viewport = document.createElement('div');
    viewport.getBoundingClientRect = () => makeRect(0, 500);
    const row = document.createElement('div');
    row.setAttribute('data-message-id', MSG_VISIBLE);
    row.getBoundingClientRect = () => makeRect(100, 180);
    viewport.appendChild(row);

    const viewportRef = createRef<HTMLElement | null>();
    viewportRef.current = viewport;

    let resolveFirst!: () => void;
    const onSeen = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValueOnce(undefined);

    const anchor: UnreadReactionAnchor = {
      messageId: MSG_VISIBLE,
      seq: 10,
      threadRootId: null,
      count: 1,
    };

    const { rerender } = renderHook(
      ({ list, active }: { list: UnreadReactionAnchor[]; active: boolean }) =>
        useReactionReadTracker({
          viewportRef,
          anchors: list,
          threadRootId: null,
          enabled: active,
          onSeen,
        }),
      { initialProps: { list: [anchor], active: true } },
    );

    // 1) Первая реакция отправляется в onSeen; оптимистичный onMutate убирает её ДО резолва промиса.
    vi.advanceTimersByTime(360);
    expect(onSeen).toHaveBeenCalledTimes(1);
    rerender({ list: [], active: false });

    // 2) HTTP-запрос завершается, очищая sentIdsRef для MSG_VISIBLE.
    resolveFirst();
    await Promise.resolve();
    await Promise.resolve();

    // 3) Второй сотрудник ставит новую реакцию на то же сообщение MSG_VISIBLE — она тоже гасится!
    rerender({ list: [{ ...anchor, count: 1 }], active: true });
    vi.advanceTimersByTime(360);
    expect(onSeen).toHaveBeenCalledTimes(2);
    expect(onSeen).toHaveBeenLastCalledWith([MSG_VISIBLE]);
  });
});
