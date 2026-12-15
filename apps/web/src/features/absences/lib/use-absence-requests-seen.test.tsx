// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  markUserInteraction,
  resetAttentionForTests,
} from '../../../shared/attention/attention-store.js';
import {
  ABSENCE_SEEN_BATCH_MS,
  ABSENCE_SEEN_DWELL_MS,
  ABSENCE_SEEN_FLUSH_MIN_MS,
  useAbsenceRequestsSeen,
} from './use-absence-requests-seen.js';

type ObserverCallback = (entries: IntersectionObserverEntry[]) => void;

class FakeIntersectionObserver {
  static instances: FakeIntersectionObserver[] = [];
  observed = new Set<Element>();
  callback: ObserverCallback;

  constructor(callback: ObserverCallback) {
    this.callback = callback;
    FakeIntersectionObserver.instances.push(this);
  }

  observe(el: Element) {
    this.observed.add(el);
  }

  unobserve(el: Element) {
    this.observed.delete(el);
  }

  disconnect() {
    this.observed.clear();
  }

  trigger(el: Element, isIntersecting: boolean, ratio = isIntersecting ? 1 : 0) {
    this.callback([
      {
        target: el,
        isIntersecting,
        intersectionRatio: ratio,
      } as IntersectionObserverEntry,
    ]);
  }
}

function Harness({
  enabled,
  ids,
  unreadIds,
  onMarkSeen,
  onExposeUnmark,
}: {
  enabled: boolean;
  ids: string[];
  unreadIds: ReadonlySet<string>;
  onMarkSeen: (seen: string[]) => void;
  onExposeUnmark?: (fn: (failed: readonly string[]) => void) => void;
}) {
  const { registerRow, unmarkFailed } = useAbsenceRequestsSeen({
    enabled,
    scrollRoot: null,
    unreadIds,
    onMarkSeen,
  });
  onExposeUnmark?.(unmarkFailed);
  return (
    <ul>
      {ids.map((id) => (
        <li key={id} data-testid={`row-${id}`} ref={registerRow(id)}>
          {id}
        </li>
      ))}
    </ul>
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  FakeIntersectionObserver.instances = [];
  vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver);
  resetAttentionForTests({ visible: true, focused: true, lastInputAt: Date.now() });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('useAbsenceRequestsSeen (#1485, В3)', () => {
  it('помечает видимую строку через 700 мс + 250 мс батч и отменяет таймер при быстром уходе', () => {
    const onMarkSeen = vi.fn();
    const { getByTestId } = render(
      <Harness
        enabled
        ids={['r1', 'r2']}
        unreadIds={new Set(['r1', 'r2'])}
        onMarkSeen={onMarkSeen}
      />,
    );
    const observer = FakeIntersectionObserver.instances[0]!;
    const r1 = getByTestId('row-r1');
    const r2 = getByTestId('row-r2');

    // Обе строки вошли во вьюпорт.
    observer.trigger(r1, true, 0.8);
    observer.trigger(r2, true, 0.8);

    // Через 400 мс r2 ушла из вьюпорта — её таймер должен отмениться.
    vi.advanceTimersByTime(400);
    observer.trigger(r2, false, 0);

    // К 700 мс созрела только r1, но батч уйдёт ещё через 250 мс.
    vi.advanceTimersByTime(ABSENCE_SEEN_DWELL_MS - 400);
    expect(onMarkSeen).not.toHaveBeenCalled();

    vi.advanceTimersByTime(ABSENCE_SEEN_BATCH_MS);
    expect(onMarkSeen).toHaveBeenCalledTimes(1);
    expect(onMarkSeen).toHaveBeenCalledWith(['r1']);
  });

  it('не гасит строки при неактивном пользователе, пока не придёт осмысленный ввод', () => {
    resetAttentionForTests({ visible: true, focused: false, lastInputAt: 0 });
    const onMarkSeen = vi.fn();
    const { getByTestId } = render(
      <Harness enabled ids={['r1']} unreadIds={new Set(['r1'])} onMarkSeen={onMarkSeen} />,
    );
    const observer = FakeIntersectionObserver.instances[0]!;
    observer.trigger(getByTestId('row-r1'), true, 1);

    vi.advanceTimersByTime(ABSENCE_SEEN_DWELL_MS + ABSENCE_SEEN_BATCH_MS + 500);
    expect(onMarkSeen).not.toHaveBeenCalled();

    // Возвращаем фокус и фиксируем ввод — таймер запускается.
    resetAttentionForTests({ visible: true, focused: true, lastInputAt: Date.now() });
    // Заново рендерим, чтобы подписчик связался с новым состоянием.
    cleanup();
    const onMarkSeen2 = vi.fn();
    const view = render(
      <Harness enabled ids={['r1']} unreadIds={new Set(['r1'])} onMarkSeen={onMarkSeen2} />,
    );
    const observer2 = FakeIntersectionObserver.instances[1]!;
    observer2.trigger(view.getByTestId('row-r1'), true, 1);
    markUserInteraction();
    vi.advanceTimersByTime(ABSENCE_SEEN_DWELL_MS + ABSENCE_SEEN_BATCH_MS);
    expect(onMarkSeen2).toHaveBeenCalledWith(['r1']);
  });

  it('досылает (flush) строки с выдержкой ≥ 250 мс при закрытии окна', () => {
    const onMarkSeen = vi.fn();
    const { getByTestId, unmount } = render(
      <Harness enabled ids={['r1']} unreadIds={new Set(['r1'])} onMarkSeen={onMarkSeen} />,
    );
    const observer = FakeIntersectionObserver.instances[0]!;
    observer.trigger(getByTestId('row-r1'), true, 1);

    // Прошло 300 мс (< 700 мс, но ≥ 250 мс) — закрываем диалог.
    vi.advanceTimersByTime(ABSENCE_SEEN_FLUSH_MIN_MS + 50);
    expect(onMarkSeen).not.toHaveBeenCalled();
    unmount();
    expect(onMarkSeen).toHaveBeenCalledTimes(1);
    expect(onMarkSeen).toHaveBeenCalledWith(['r1']);
  });

  it('ограничивает повторы unmarkFailed лимитом ABSENCE_SEEN_MAX_RETRIES без бесконечного цикла (#1485)', () => {
    let unmark: (failed: readonly string[]) => void = () => {};
    const onMarkSeen = vi.fn((seen: string[]) => {
      unmark(seen);
    });
    const { getByTestId, rerender } = render(
      <Harness
        enabled
        ids={['r1']}
        unreadIds={new Set(['r1'])}
        onMarkSeen={onMarkSeen}
        onExposeUnmark={(fn) => {
          unmark = fn;
        }}
      />,
    );
    const observer = FakeIntersectionObserver.instances[0]!;
    observer.trigger(getByTestId('row-r1'), true, 1);

    // Попытка 1: падает, unmarkFailed разрешает ещё одну попытку при обновлении unreadIds.
    vi.advanceTimersByTime(ABSENCE_SEEN_DWELL_MS + ABSENCE_SEEN_BATCH_MS);
    expect(onMarkSeen).toHaveBeenCalledTimes(1);

    // Эмулируем откат кэша (новый объект Set с тем же r1) → запускается попытка 2.
    rerender(
      <Harness
        enabled
        ids={['r1']}
        unreadIds={new Set(['r1'])}
        onMarkSeen={onMarkSeen}
        onExposeUnmark={(fn) => {
          unmark = fn;
        }}
      />,
    );
    vi.advanceTimersByTime(ABSENCE_SEEN_DWELL_MS + ABSENCE_SEEN_BATCH_MS);
    expect(onMarkSeen).toHaveBeenCalledTimes(2);

    // Повторный откат кэша после исчерпания лимита больше НЕ запускает запрос.
    rerender(
      <Harness
        enabled
        ids={['r1']}
        unreadIds={new Set(['r1'])}
        onMarkSeen={onMarkSeen}
        onExposeUnmark={(fn) => {
          unmark = fn;
        }}
      />,
    );
    vi.advanceTimersByTime((ABSENCE_SEEN_DWELL_MS + ABSENCE_SEEN_BATCH_MS) * 5);
    expect(onMarkSeen).toHaveBeenCalledTimes(2);
  });
});
